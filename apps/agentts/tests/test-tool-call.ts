#!/usr/bin/env bun
/**
 * Agent tool-call trap (PM sequence 2026-12-23b slice 1).
 *   A. Registry CLI: add/list/remove, dup/unknown-flag/missing
 *      --cmd refused named, namespace-scoped (tool invisible
 *      cross-namespace), corrupt registry fails closed.
 *   B. Basic call: input JSON stdin -> output JSON, attempts
 *      + done journaled, timeline plain words.
 *   C. Retry: flaky tool succeeds attempt 3 (counter proves
 *      3 runs); always-failing throws ToolCallFailed named
 *      after 2 attempts, journaled failed.
 *   D. Cache: first cache:true runs (count 1), second run
 *      hit named cacheHit, tool does not run (count stays 1).
 *   E. Hostile: unknown tool / secret-named key / bad retry /
 *      bad timeout + direct-trap unknown-field/bad-tool/
 *      nested-secret refused named ToolCallRefusal, clean
 *      call after still works, no tool-call-done for refusals.
 *   F. Cross-shift: driver SIGKILLed in slow exec after the
 *      tool result journaled; restart completes, tool ran
 *      exactly once.
 *   G. Mock leg: host-owned, real tool under mock adapter.
 *   TOOL_CALL_WORKDIR=<dir> bun tests/test-tool-call.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-tool-call.ts");
const WORKDIR = process.env.TOOL_CALL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "tool-call-"));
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
function counter(sd: string): string[] {
  const p = path.join(sd, "counter.txt");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
}
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, counterFile: path.join(sd, "counter.txt"), label: runId }),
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
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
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
// Tool scripts (operator-registered commands).
const scripts = stateDirFor("scripts");
function toolScript(name: string, body: string): string {
  const p = path.join(scripts, name);
  fs.writeFileSync(p, body); fs.chmodSync(p, 0o755); return p;
}
const echoTool = toolScript("echo-tool.sh",
  `#!/bin/sh\ninput=$(cat)\nlabel=$(printf '%s' "$input" | sed -n 's/.*"label":"\\([^"]*\\)".*/\\1/p')\nn=$(printf '%s' "$input" | sed -n 's/.*"n":\\([0-9]*\\).*/\\1/p')\nprintf '{"label":"%s","doubled":%s}' "$label" "$((n * 2))"\n`);
const flakyTool = toolScript("flaky-tool.sh",
  `#!/bin/sh\ninput=$(cat)\ncf=$(printf '%s' "$input" | sed -n 's/.*"counterFile":"\\([^"]*\\)".*/\\1/p')\nprintf 'try\\n' >> "$cf"\ntries=$(wc -l < "$cf" | tr -d ' ')\nif [ "$tries" -lt 3 ]; then printf 'not yet\\n' >&2; exit 1; fi\nprintf '{"tries":%s}' "$tries"\n`);
const failTool = toolScript("fail-tool.sh", `#!/bin/sh\ncat >/dev/null\nprintf 'always broken\\n' >&2\nexit 3\n`);
const countTool = toolScript("count-tool.sh",
  `#!/bin/sh\ninput=$(cat)\ncf=$(printf '%s' "$input" | sed -n 's/.*"counterFile":"\\([^"]*\\)".*/\\1/p')\nprintf 'count\\n' >> "$cf"\nc=$(wc -l < "$cf" | tr -d ' ')\nprintf '{"count":%s}' "$c"\n`);
function registerTools(sd: string, namespace?: string): void {
  for (const [name, cmd] of [["echo-tool", echoTool], ["flaky-tool", flakyTool],
    ["fail-tool", failTool], ["count-tool", countTool]] as const) {
    const r = cli(["tool", "add", name, "--cmd", cmd,
      ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
    if (r.rc !== 0) check(false, `register ${name}: ${r.err}`);
  }
}

// ---------------------------------------------------------------- A. registry
{
  const sd = stateDirFor("registry");
  registerTools(sd);
  const list = cli(["tool", "list", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.tools.length === 4 && parsed.tools[0].name === "count-tool",
    `A OK: tool list names 4 registered tools`);
  const dup = cli(["tool", "add", "echo-tool", "--cmd", echoTool, "--state-dir", sd]);
  check(dup.rc === 1 && dup.err.includes("already exists"), `A OK: duplicate tool refused named`);
  const noCmd = cli(["tool", "add", "x-tool", "--state-dir", sd]);
  check(noCmd.rc === 1 && noCmd.err.includes("needs --cmd"), `A OK: add without --cmd refused named`);
  const badFlag = cli(["tool", "add", "x-tool", "--cmd", echoTool, "--bogus", "1", "--state-dir", sd]);
  check(badFlag.rc === 1 && badFlag.err.includes("unknown flag"), `A OK: unknown flag refused named`);
  const rm = cli(["tool", "remove", "fail-tool", "--state-dir", sd]);
  const rmAgain = cli(["tool", "remove", "fail-tool", "--state-dir", sd]);
  check(rm.rc === 0 && rmAgain.rc === 1 && rmAgain.err.includes("no tool"),
    `A OK: remove works once, second remove refused named`);
  cli(["tool", "add", "fail-tool", "--cmd", failTool, "--state-dir", sd]);
  // Namespace scope: tools registered in default are invisible in proj-a.
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const crossList = cli(["tool", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(crossList.out).tools.length === 0,
    `A OK: tool registry is namespace-scoped (proj-a sees none)`);
  // Corrupt registry fails closed.
  const sd2 = stateDirFor("corrupt");
  fs.mkdirSync(path.join(sd2, "tools"), { recursive: true });
  fs.writeFileSync(path.join(sd2, "tools", "default.json"), "{not json");
  const corrupt = cli(["tool", "list", "--state-dir", sd2]);
  check(corrupt.rc === 1 && corrupt.err.includes("corrupt"),
    `A OK: corrupt tool registry fails closed named`);
}

// ---------------------------------------------------------------- B. basic
{
  const sd = stateDirFor("basic"); registerTools(sd);
  const r = runMode(sd, "tool-b1", "basic");
  check(queueStatus(sd, "tool-b1") === "done" && r.result?.value === "echo-tool:tool-b1:42:attempts1:cachefalse",
    `B OK: typed tool call input->output (${r.err.slice(0, 200)})`);
  const ev = journalEvents(sd, "tool-b1").filter((e) => String(e.event).startsWith("tool-call-"));
  check(ev.map((e) => e.event).join(",") === "tool-call-attempt,tool-call-done" &&
    ev[1].tool === "echo-tool" && ev[1].cacheHit === false,
    `B OK: attempt + done journaled`);
  const tl = cli(["timeline", "tool-b1", "--state-dir", sd]);
  check(tl.out.includes("tool finished") && tl.out.includes("echo-tool"),
    `B OK: timeline names the tool call in plain words`);
}

// ---------------------------------------------------------------- C. retry/fail
{
  const sd = stateDirFor("retry"); registerTools(sd);
  const r = runMode(sd, "tool-c1", "retry");
  check(r.result?.value === "retry:tries3:attempts3" && counter(sd).length === 3,
    `C OK: retry policy re-runs flaky tool to success on attempt 3`);
  const attempts = journalEvents(sd, "tool-c1").filter((e) => e.event === "tool-call-attempt");
  check(attempts.length === 3 && attempts[0].failure && attempts[2].exitCode === 0,
    `C OK: every attempt journaled with failure/success`);
  const f = runMode(sd, "tool-c2", "fail");
  check(f.result?.value === "fail-caught" &&
    String(f.result?.lines?.[0]).includes("ToolCallFailed") &&
    String(f.result?.lines?.[0]).includes("after 2 attempt"),
    `C OK: exhausting attempts throws ToolCallFailed named (${f.result?.lines?.[0]})`);
  check(journalEvents(sd, "tool-c2").some((e) => e.event === "tool-call-failed" && e.attempts === 2),
    `C OK: tool-call-failed journaled`);
}

// ---------------------------------------------------------------- D. cache
{
  const sd = stateDirFor("cache"); registerTools(sd);
  const first = runMode(sd, "tool-d1", "cache");
  const second = runMode(sd, "tool-d2", "cache");
  check(first.result?.value === "cache:count1:attempts1:hitfalse" &&
    second.result?.value === "cache:count1:attempts0:hittrue" && counter(sd).length === 1,
    `D OK: cache hit named, tool did not re-run (counter=1)`);
  const ev = journalEvents(sd, "tool-d2").filter((e) => e.event === "tool-call-done");
  check(ev.length === 1 && ev[0].cacheHit === true && typeof ev[0].cacheKey === "string",
    `D OK: journal names the cache hit + key`);
}

// ---------------------------------------------------------------- E. hostile
{
  const sd = stateDirFor("hostile"); registerTools(sd);
  const r = runMode(sd, "tool-e1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("unknown-tool ToolCallRefusal") && lines.includes("not registered") &&
    lines.includes("secret-key ToolCallRefusal") && lines.includes("secret-named") &&
    lines.includes("bad-retry ToolCallRefusal") && lines.includes("bad-timeout ToolCallRefusal") &&
    lines.includes("clean 2"),
    `E OK: hostile calls refused named, clean call after works (${lines.slice(0, 300)})`);
  const done = journalEvents(sd, "tool-e1").filter((e) => e.event === "tool-call-done");
  check(done.length === 1, `E OK: only the clean call journaled done (refusals ran nothing)`);
  const d = runMode(sd, "tool-e2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-unknown-field ToolCallRefusal") &&
    dlines.includes("direct-bad-tool ToolCallRefusal") &&
    dlines.includes("direct-secret ToolCallRefusal") && dlines.includes("clean 4"),
    `E OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- F. kill cross-shift
{
  const sd = stateDirFor("kill"); registerTools(sd);
  check(submit(sd, "tool-f1", "kill").rc === 0, `F OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  // Kill point is the trap-dispatched record, not tool-call-done:
  // tool-call-done is journaled inside the trap resolution, before
  // the host records the dispatch result — killing in that window
  // (wide under load; daily tier-1 2026-12-23c, counter=2) leaves
  // no recorded answer, so replay legitimately re-runs the tool.
  // trap-dispatched is the record replay delivers from.
  const saw = await waitFor(
    () => journalEvents(sd, "tool-f1").some(
      (e) => e.event === "trap-dispatched" && e.type === "toolCall") && counter(sd).length === 1,
    300_000, "tool result journaled, slow exec running");
  check(saw, `F OK: tool done + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "tool-f1") !== "done") drv2 = drive(sd);
  const r = result(sd, "tool-f1");
  check(drv2.rc === 0 && queueStatus(sd, "tool-f1") === "done" &&
    r.value === "kill:count1:slow-done" && counter(sd).length === 1,
    `F OK: restart completes exactly once, journaled tool result not re-run (rc=${drv2.rc} status=${queueStatus(sd, "tool-f1")} value=${r.value} counter=${counter(sd).length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- G. mock
{
  const sd = stateDirFor("mock"); registerTools(sd);
  const r = runMode(sd, "tool-g1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "tool-g1") === "done" && r.result?.value === "echo-tool:tool-g1:42:attempts1:cachefalse",
    `G OK: mock leg — host-owned tool really runs (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
