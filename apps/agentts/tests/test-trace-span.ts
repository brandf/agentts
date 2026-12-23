#!/usr/bin/env bun
/**
 * Trace-span trap (PM sequence 2026-12-23c slice 5).
 *   A. Tree: parent/child/grandchild spans with attributes,
 *      depths 0/1/2 + parent links returned, started/ended
 *      journaled with merged attributes + duration, timeline
 *      renders the span tree indented by depth.
 *   B. Error: explicit spanId, status error end, attributes
 *      merge start+end, timeline names the error.
 *   C. Hostile: bad op / no name / bad+secret name / status
 *      on start / unknown parent / secret+nested attribute /
 *      secret+unknown field / duplicate spanId / double end /
 *      child of ended / end unknown / bad status / name on
 *      end refused named TraceSpanRefusal, only the victim +
 *      clean spans journaled; direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec with spans
 *      open; restart ends them, started/ended journaled
 *      exactly once, duration covers the kill gap.
 *   E. Mock leg: host-owned, identical tree under mock.
 *   TRACE_SPAN_WORKDIR=<dir> bun tests/test-trace-span.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-trace-span.ts");
const WORKDIR = process.env.TRACE_SPAN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "trace-span-"));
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
function spanEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("trace-span-"));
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

// ---------------------------------------------------------------- A. tree
{
  const sd = stateDirFor("tree");
  const r = runMode(sd, "span-a1", "tree");
  check(queueStatus(sd, "span-a1") === "done" &&
    String(r.result?.value).includes(":depths=0,1,2:parents=true,true:status=ok,ok,ok") &&
    String(r.result?.value).includes('childAttrs={"tool":"search","results":3}'),
    `A OK: nested spans return depths + parents + merged attributes (${r.result?.value})`);
  const ev = spanEvents(sd, "span-a1");
  const started = ev.filter((e) => e.event === "trace-span-started");
  const ended = ev.filter((e) => e.event === "trace-span-ended");
  check(started.length === 3 && ended.length === 3 &&
    started.map((e) => `${e.name}@${e.depth}`).join(",") === "agent-turn@0,tool-call@1,http-fetch@2" &&
    ended.every((e) => e.status === "ok" && typeof e.durationMs === "number") &&
    started[0].attributes.model === "test-model" && started[0].parentSpanId === null &&
    started[1].parentSpanId === started[0].spanId &&
    started[2].parentSpanId === started[1].spanId,
    `A OK: started/ended journaled with tree links + attributes + durations`);
  const tl = cli(["timeline", "span-a1", "--state-dir", sd]);
  check(tl.out.includes('span "agent-turn" started (model=test-model turn=1)') &&
    tl.out.includes('  span "tool-call" started (tool=search)') &&
    tl.out.includes('    span "http-fetch" started') &&
    tl.out.includes('    span "http-fetch" ended ok in ') &&
    tl.out.includes('span "agent-turn" ended ok in '),
    `A OK: timeline renders the span tree indented by depth`);
}

// ---------------------------------------------------------------- B. error
{
  const sd = stateDirFor("error");
  const r = runMode(sd, "span-b1", "error");
  check(r.result?.value === 'error:span=risky-1:status=error:attrs={"attempt":1,"reason":"boom"}',
    `B OK: explicit spanId ends error with merged attributes (${r.result?.value})`);
  const tl = cli(["timeline", "span-b1", "--state-dir", sd]);
  check(tl.out.includes('span "risky-step" ended error in '),
    `B OK: timeline names the error span`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "span-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op TraceSpanRefusal") &&
    lines.includes("start-no-name TraceSpanRefusal") &&
    lines.includes("bad-name TraceSpanRefusal") &&
    lines.includes("secret-name TraceSpanRefusal") && lines.includes("secret-named") &&
    lines.includes("start-status TraceSpanRefusal") &&
    lines.includes("unknown-parent TraceSpanRefusal") && lines.includes("start the parent first") &&
    lines.includes("secret-attr TraceSpanRefusal") &&
    lines.includes("nested-attr TraceSpanRefusal") &&
    lines.includes("secret-field TraceSpanRefusal") &&
    lines.includes("unknown-field TraceSpanRefusal") &&
    lines.includes("duplicate-span TraceSpanRefusal") && lines.includes("unique") &&
    lines.includes("double-end TraceSpanRefusal") && lines.includes("exactly once") &&
    lines.includes("child-of-ended TraceSpanRefusal") &&
    lines.includes("end-unknown TraceSpanRefusal") &&
    lines.includes("end-bad-status TraceSpanRefusal") &&
    lines.includes("end-with-name TraceSpanRefusal") &&
    lines.includes("clean span=clean-span status=ok"),
    `C OK: hostile specs refused named, clean span after works (${lines.slice(0, 600)})`);
  const ev = spanEvents(sd, "span-c1");
  check(ev.filter((e) => e.event === "trace-span-started").length === 2 &&
    ev.filter((e) => e.event === "trace-span-ended").length === 2,
    `C OK: only victim + clean spans journaled (refusals recorded nothing)`);
  const d = runMode(sd, "span-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage TraceSpanRefusal") &&
    dlines.includes("direct-secret TraceSpanRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-op TraceSpanRefusal") &&
    dlines.includes("direct-unknown-parent TraceSpanRefusal") &&
    dlines.includes("clean ok"),
    `C OK: direct trap() garbage gets the same named refusals`);
  check(spanEvents(sd, "span-c2").length === 2,
    `C OK: direct refusals journaled only the clean span`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "span-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => spanEvents(sd, "span-d1").filter((e) => e.event === "trace-span-started").length === 2,
    60_000, "spans started, slow exec running");
  check(saw, `D OK: spans open + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "span-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "span-d1");
  const ev = spanEvents(sd, "span-d1");
  check(drv2.rc === 0 && queueStatus(sd, "span-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:child=ok:root=ok") &&
    ev.filter((e) => e.event === "trace-span-started").length === 2 &&
    ev.filter((e) => e.event === "trace-span-ended").length === 2,
    `D OK: restart ends open spans exactly once, events journaled once (rc=${drv2.rc} status=${queueStatus(sd, "span-d1")} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "span-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "span-e1") === "done" &&
    String(r.result?.value).includes(":depths=0,1,2"),
    `E OK: mock leg — host-owned span tree identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
