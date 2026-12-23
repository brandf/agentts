#!/usr/bin/env bun
/**
 * Agent-plan trap (PM sequence 2026-12-23c slice 7).
 *   A. Basic: create 3 steps (one in_progress), updates to
 *      done with note, get returns states + counts, journal
 *      plan-created/-updated, timeline plain words.
 *   B. States: blocked -> in_progress -> done, skipped,
 *      complete:true counts exact.
 *   C. Hostile: get-no-plan / bad op / empty steps /
 *      duplicate step / secret step id+field / bad initial
 *      status / secret+unknown field / duplicate plan /
 *      unknown plan/step / same-status / bad status /
 *      terminal update / update-with-steps refused named
 *      PlanRefusal, only the clean plan journaled;
 *      direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      create+update; restart get shows the same states,
 *      plan completes, events journaled exactly once.
 *   E. Mock leg: host-owned, identical basic plan.
 *   AGENT_PLAN_WORKDIR=<dir> bun tests/test-agent-plan.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-agent-plan.ts");
const WORKDIR = process.env.AGENT_PLAN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "agent-plan-"));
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
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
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
function planEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("plan-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}

// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "plan-a1", "basic");
  check(queueStatus(sd, "plan-a1") === "done" &&
    String(r.result?.value).includes("plan=plan-basic:steps=research=done,build=done,verify=pending") &&
    String(r.result?.value).includes('"done":2') &&
    String(r.result?.value).includes("complete=false:note=found it"),
    `A OK: create/update/get returns states + counts + note (${r.result?.value})`);
  const ev = planEvents(sd, "plan-a1");
  check(ev.filter((e) => e.event === "plan-created").length === 1 &&
    ev.filter((e) => e.event === "plan-updated").length === 2 &&
    ev.find((e) => e.event === "plan-created")?.name === "ship-it" &&
    ev.filter((e) => e.event === "plan-updated")[0].from === "pending" &&
    ev.filter((e) => e.event === "plan-updated")[0].to === "done" &&
    ev.filter((e) => e.event === "plan-updated")[0].note === "found it",
    `A OK: plan-created/-updated journaled with from->to + note`);
  const tl = cli(["timeline", "plan-a1", "--state-dir", sd]);
  check(tl.out.includes('plan "ship-it" created — 3 step(s): research, build, verify') &&
    tl.out.includes('plan step "research" pending -> done — found it'),
    `A OK: timeline names plan + updates in plain words`);
}

// ---------------------------------------------------------------- B. states
{
  const sd = stateDirFor("states");
  const r = runMode(sd, "plan-b1", "states");
  check(String(r.result?.value).includes("steps=a=done,b=skipped,c=done") &&
    String(r.result?.value).includes('"done":2') &&
    String(r.result?.value).includes('"skipped":1') &&
    String(r.result?.value).includes("complete=true"),
    `B OK: blocked->in_progress->done + skipped completes (${r.result?.value})`);
  const ups = planEvents(sd, "plan-b1").filter((e) => e.event === "plan-updated");
  check(ups.map((e) => `${e.stepId}:${e.from}->${e.to}`).join(",") ===
    "a:pending->blocked,a:blocked->in_progress,a:in_progress->done,b:pending->skipped,c:pending->done",
    `B OK: every transition journaled in order`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "plan-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("get-no-plan PlanRefusal") && lines.includes("no plan yet") &&
    lines.includes("bad-op PlanRefusal") &&
    lines.includes("empty-steps PlanRefusal") &&
    lines.includes("duplicate-step PlanRefusal") && lines.includes("unique") &&
    lines.includes("secret-step-id PlanRefusal") && lines.includes("secret-named") &&
    lines.includes("bad-initial-status PlanRefusal") &&
    lines.includes("secret-step-field PlanRefusal") &&
    lines.includes("secret-field PlanRefusal") &&
    lines.includes("unknown-field PlanRefusal") &&
    lines.includes("duplicate-plan PlanRefusal") &&
    lines.includes("unknown-plan PlanRefusal") &&
    lines.includes("unknown-step PlanRefusal") &&
    lines.includes("same-status PlanRefusal") &&
    lines.includes("bad-status PlanRefusal") &&
    lines.includes("terminal-update PlanRefusal") && lines.includes("terminal") &&
    lines.includes("update-with-steps PlanRefusal") &&
    lines.includes("clean plan=plan-hostile:steps=a=done,b=pending"),
    `C OK: hostile specs refused named, clean plan intact (${lines.slice(0, 700)})`);
  const ev = planEvents(sd, "plan-c1");
  check(ev.filter((e) => e.event === "plan-created").length === 1 &&
    ev.filter((e) => e.event === "plan-updated").length === 1,
    `C OK: only the clean create + one update journaled`);
  const d = runMode(sd, "plan-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage PlanRefusal") &&
    dlines.includes("direct-secret PlanRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-op PlanRefusal") &&
    dlines.includes("direct-unknown-step PlanRefusal") &&
    dlines.includes("clean plan=plan-"),
    `C OK: direct trap() garbage gets the same named refusals`);
  check(planEvents(sd, "plan-c2").length === 1,
    `C OK: direct refusals journaled only the clean create`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "plan-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => planEvents(sd, "plan-d1").some((e) => e.event === "plan-updated"),
    60_000, "plan created+updated, slow exec running");
  check(saw, `D OK: plan created + updated + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "plan-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "plan-d1");
  const lines = (r?.lines ?? []).join("\n");
  const ev = planEvents(sd, "plan-d1");
  check(drv2.rc === 0 && queueStatus(sd, "plan-d1") === "done" &&
    lines.includes("after-kill plan=plan-kill:steps=first=in_progress,second=pending") &&
    String(r.value).startsWith("kill:slow-done:plan=plan-kill:steps=first=done,second=done") &&
    String(r.value).includes("complete=true") &&
    ev.filter((e) => e.event === "plan-created").length === 1 &&
    ev.filter((e) => e.event === "plan-updated").length === 3,
    `D OK: plan survives SIGKILL, restart completes exactly once (rc=${drv2.rc} status=${queueStatus(sd, "plan-d1")} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "plan-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "plan-e1") === "done" &&
    String(r.result?.value).includes("steps=research=done,build=done,verify=pending"),
    `E OK: mock leg — host-owned plan identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
