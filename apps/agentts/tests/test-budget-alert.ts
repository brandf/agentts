#!/usr/bin/env bun
/**
 * Budget-alert trap (PM sequence 2026-12-23d slice 3).
 *   A. Basic: ok -> warn (both thresholds alert journaled
 *      once) -> warn again with no new alerts, timeline
 *      plain words, budget-alert list queries alerts.
 *   B. Park: hard cap parks held budget-parked; wrong
 *      raise refused named still held; operator raise
 *      resumes status raised journaled budget-raised;
 *      next check runs under the raised cap; list queries
 *      alert+raised; give on non-parked refused named.
 *   C. Hostile: no cap / warn inverted / negative spend /
 *      bad tokens / secret name+field / unknown field /
 *      threshold drift (self-raise) / decreasing spend
 *      refused named BudgetRefusal, only clean checks
 *      journaled; direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      the warn alert; restart reaches the cap, parks,
 *      raise completes exactly once, alerts journaled once.
 *   E. Mock leg: hard cap parks identically, raise resumes.
 *   BUDGET_ALERT_WORKDIR=<dir> bun tests/test-budget-alert.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-budget-alert.ts");
const WORKDIR = process.env.BUDGET_ALERT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "budget-alert-"));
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
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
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
function budgetEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("budget-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId, opts.namespace), err: `${s.err} ${d.err}`.trim() };
}



// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "bud-a1", "basic");
  check(queueStatus(sd, "bud-a1") === "done" &&
    String(r.result?.value).includes("basic:ok:$2/100tok") &&
    String(r.result?.value).includes("basic:warn:$9/900tok:cap$10/1000tok:alerts=warn-usd+warn-tokens") &&
    String(r.result?.value).includes("basic:warn:$9.5/950tok:cap$10/1000tok:alerts=none"),
    `A OK: ok -> warn both thresholds -> warn, alerts once (${r.result?.value} ${r.err.slice(0, 200)})`);
  const ev = budgetEvents(sd, "bud-a1");
  check(ev.filter((e) => e.event === "budget-alert").length === 2 &&
    ev.filter((e) => e.event === "budget-checked").length === 3,
    `A OK: two budget-alert + three budget-checked journaled`);
  const tl = cli(["timeline", "bud-a1", "--state-dir", sd]);
  check(tl.out.includes('budget "basic" warning (warn-usd)'),
    `A OK: timeline names the budget warning in plain words`);
  const list = cli(["budget-alert", "list", "bud-a1", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.alerts.length === 2 &&
    parsed.alerts.every((a: any) => a.status === "alert"),
    `A OK: budget-alert list queries the alerts`);
}

// ---------------------------------------------------------------- B. park + raise
{
  const sd = stateDirFor("park");
  submit(sd, "bud-b1", "park");
  drive(sd);
  check(queueStatus(sd, "bud-b1") === "held", `B OK: hard cap parks held`);
  const parked = budgetEvents(sd, "bud-b1").filter((e) => e.event === "budget-parked");
  check(parked.length === 1 && parked[0].name === "park" &&
    parked[0].costUsd === 12 && parked[0].capUsd === 10 &&
    String(parked[0].question).includes("budget-alert give"),
    `B OK: budget-parked journaled with spend/cap + raise verb`);
  const wrong = cli(["budget-alert", "give", "bud-b1", "--raise-usd", "11", "--state-dir", sd]);
  check(wrong.rc === 1 && `${wrong.out}${wrong.err}`.includes("does not clear the park") &&
    queueStatus(sd, "bud-b1") === "held",
    `B OK: raise below spend refused named, still held`);
  const wrongKind = cli(["budget-alert", "give", "bud-b1", "--raise-tokens", "5000", "--state-dir", sd]);
  check(wrongKind.rc === 1 && queueStatus(sd, "bud-b1") === "held",
    `B OK: token-only raise does not clear a dollar park`);
  const give = cli(["budget-alert", "give", "bud-b1", "--raise-usd", "20",
    "--by", "alice", "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "bud-b1");
  check(give.rc === 0 && queueStatus(sd, "bud-b1") === "done" &&
    String(r.value).includes("park:raised:$12/100tok:cap$20/1000tok") &&
    String(r.value).includes("park:warn:$13/200tok:cap$20/1000tok:alerts=warn-usd"),
    `B OK: operator raise resumes raised, next check under raised cap (${r.value})`);
  const ev = budgetEvents(sd, "bud-b1");
  check(ev.filter((e) => e.event === "budget-parked").length === 1 &&
    ev.filter((e) => e.event === "budget-raised").length === 1 &&
    ev.find((e) => e.event === "budget-raised")?.by === "alice",
    `B OK: park + raise journaled once with by-name`);
  const list = cli(["budget-alert", "list", "bud-b1", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(parsed.alerts.some((a: any) => a.status === "raised" && a.by === "alice") &&
    parsed.alerts.some((a: any) => a.status === "alert"),
    `B OK: budget-alert list queries alert + raised`);
  const giveDone = cli(["budget-alert", "give", "bud-b1", "--raise-usd", "30", "--state-dir", sd]);
  check(giveDone.rc === 1 && `${giveDone.out}${giveDone.err}`.includes("not parked at a budget-alert trap"),
    `B OK: give on non-parked run refused named`);
  const tl = cli(["timeline", "bud-b1", "--state-dir", sd]);
  check(tl.out.includes('budget "park" hard cap reached — parked held') &&
    tl.out.includes('budget "park" cap raised by alice'),
    `B OK: timeline names park + raise in plain words`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "bud-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("no-cap BudgetRefusal") &&
    lines.includes("warn-inverted BudgetRefusal") &&
    lines.includes("negative-spend BudgetRefusal") &&
    lines.includes("bad-tokens BudgetRefusal") &&
    lines.includes("secret-name BudgetRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field BudgetRefusal") &&
    lines.includes("unknown-field BudgetRefusal") &&
    lines.includes("threshold-drift BudgetRefusal") && lines.includes("drift") &&
    lines.includes("decreasing-spend BudgetRefusal") && lines.includes("monotonic") &&
    lines.includes("clean hostile:ok:$5/100tok") &&
    lines.includes("hostile:ok:$6/100tok"),
    `C OK: hostile specs refused named, clean budget intact (${lines.slice(0, 700)})`);
  check(budgetEvents(sd, "bud-c1").filter((e) => e.event === "budget-checked").length === 2 &&
    budgetEvents(sd, "bud-c1").length === 2,
    `C OK: only the two clean checks journaled`);
  const d = runMode(sd, "bud-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage BudgetRefusal") &&
    dlines.includes("direct-secret BudgetRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-no-cap BudgetRefusal") &&
    dlines.includes("clean direct:ok:$1/0tok"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "bud-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => budgetEvents(sd, "bud-d1").some((e) => e.event === "budget-alert"),
    60_000, "warn alert journaled, slow exec running");
  check(saw, `D OK: warn alert journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "bud-d1") !== "held" && queueStatus(sd, "bud-d1") !== "done") drv2 = drive(sd);
  check(queueStatus(sd, "bud-d1") === "held",
    `D OK: restart reaches hard cap and parks (status=${queueStatus(sd, "bud-d1")} err=${drv2.err.slice(0, 200)})`);
  const give = cli(["budget-alert", "give", "bud-d1", "--raise-usd", "20", "--state-dir", sd]);
  drive(sd);
  const r = result(sd, "bud-d1");
  const ev = budgetEvents(sd, "bud-d1");
  check(give.rc === 0 && queueStatus(sd, "bud-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:kill:warn:$9/100tok") &&
    String(r.value).includes("kill:raised:$12/200tok:cap$20/1000tok") &&
    ev.filter((e) => e.event === "budget-alert").length === 1 &&
    ev.filter((e) => e.event === "budget-parked").length === 1 &&
    ev.filter((e) => e.event === "budget-raised").length === 1,
    `D OK: SIGKILL cross-shift completes exactly once, events journaled once (value=${r.value})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  submit(sd, "bud-e1", "mock", { adapter: "mock" });
  drive(sd, { adapter: "mock" });
  const parked = budgetEvents(sd, "bud-e1").filter((e) => e.event === "budget-parked");
  check(queueStatus(sd, "bud-e1") === "held" && parked.length === 1,
    `E OK: mock leg parks at hard cap identically`);
  const give = cli(["budget-alert", "give", "bud-e1", "--raise-usd", "20", "--state-dir", sd]);
  drive(sd, { adapter: "mock" });
  const r = result(sd, "bud-e1");
  check(give.rc === 0 && queueStatus(sd, "bud-e1") === "done" &&
    String(r.value).includes("park:raised:$12/100tok:cap$20/1000tok"),
    `E OK: mock leg raise resumes raised (${r.value})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
