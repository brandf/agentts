#!/usr/bin/env bun
/**
 * Multi-agent handoff trap (PM sequence 2026-12-23b slice 2).
 *   A. Basic: packet to child workflow, return channel result,
 *      handoff-begin/return journaled once, timeline words.
 *   B. Child gate holds parent; fresh-process deliver-gate to
 *      child + drive returns; counter exactly once.
 *   C. Child failure throws HandoffFailed named, journaled.
 *   D. Hostile: secret context / bad agent / bad channel /
 *      direct unknown-field / direct missing child refused
 *      named HandoffRefusal, clean handoff after works;
 *      non-literal `to` refused at extraction named.
 *   E. Cross-shift: driver SIGKILLed while child in slow exec
 *      after its counter effect recorded; restart resumes the
 *      same child, counter exactly once, return proven.
 *   F. Namespace: parent in proj-a invisible from default.
 *   G. Mock leg.
 *   HANDOFF_WORKDIR=<dir> bun tests/test-handoff.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-handoff.ts");
const NONLITERAL = path.join(ROOT, "tests", "workflows", "workflow-handoff-nonliteral.ts");
const WORKDIR = process.env.HANDOFF_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "handoff-"));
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

// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "hand-a1", "basic");
  check(queueStatus(sd, "hand-a1") === "done" &&
    r.result?.value === "hello hand-a1 from researcher|returned:true|agent:researcher|child:hand-a1/trap-0/child|hash:64",
    `A OK: handoff packet + return channel (${r.err.slice(0, 200)} value=${r.result?.value})`);
  const ev = journalEvents(sd, "hand-a1").filter((e) => String(e.event).startsWith("handoff-"));
  check(ev.map((e) => e.event).join(",") === "handoff-begin,handoff-return" &&
    ev[0].agent === "researcher" && typeof ev[0].contextHash === "string" &&
    typeof ev[1].resultHash === "string",
    `A OK: handoff-begin/return journaled with hashes`);
  const tl = cli(["timeline", "hand-a1", "--state-dir", sd]);
  check(tl.out.includes("handed off") && tl.out.includes("handoff returned"),
    `A OK: timeline names handoff + return`);
}

// ---------------------------------------------------------------- B. child gate
{
  const sd = stateDirFor("gate");
  check(submit(sd, "hand-b1", "gate").rc === 0, `B OK: gate handoff submitted`);
  drive(sd);
  check(queueStatus(sd, "hand-b1") === "held" && counter(sd).length === 1,
    `B OK: child gate holds parent (status=${queueStatus(sd, "hand-b1")})`);
  const inbox = cli(["inbox", "--json", "--state-dir", sd]);
  check(inbox.out.includes("hand-b1"), `B OK: inbox lists the held parent`);
  const deliver = cli(["deliver-gate", "hand-b1/trap-0/child", '{"answer":"yes"}', "--state-dir", sd]);
  const drv = drive(sd);
  const r = result(sd, "hand-b1");
  check(deliver.rc === 0 && drv.rc === 0 && queueStatus(sd, "hand-b1") === "done" &&
    String(r.value).startsWith("gate:yes:hand-b1|returned:true") && counter(sd).length === 1,
    `B OK: fresh-process gate answer returns through handoff exactly once (value=${r.value} err=${deliver.err.slice(0, 150)})`);
}

// ---------------------------------------------------------------- C. child failure
{
  const sd = stateDirFor("fail");
  const r = runMode(sd, "hand-c1", "fail");
  check(r.result?.value === "fail-caught" &&
    String(r.result?.lines?.[0]).includes("HandoffFailed") &&
    String(r.result?.lines?.[0]).includes("child hand-c1/trap-0/child failed"),
    `C OK: child failure throws HandoffFailed named (${r.result?.lines?.[0]})`);
  check(journalEvents(sd, "hand-c1").some((e) => e.event === "handoff-failed"),
    `C OK: handoff-failed journaled`);
}

// ---------------------------------------------------------------- D. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "hand-d1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("secret-context HandoffRefusal") &&
    lines.includes("bad-agent HandoffRefusal") &&
    lines.includes("bad-channel HandoffRefusal") &&
    lines.includes("direct-unknown-field HandoffRefusal") &&
    lines.includes("direct-missing-child HandoffRefusal") &&
    lines.includes("clean hello hand-d1"),
    `D OK: hostile handoffs refused named, clean after works (${lines.slice(0, 400)})`);
  const begins = journalEvents(sd, "hand-d1").filter((e) => e.event === "handoff-begin");
  check(begins.length === 2, `D OK: only direct-missing + clean journaled begin (refusals before begin ran nothing, begins=${begins.length})`);
  const sd2 = stateDirFor("nonliteral");
  const sub = cli(["run", NONLITERAL, "--run-id", "hand-d2", "--adapter", "direct",
    "--input", '{"target":"./workflow-handoff-child.ts"}', "--state-dir", sd2]);
  check(sub.rc === 1 && sub.err.includes("handoff to must be a string literal"),
    `D OK: non-literal handoff target refused at extraction named (${sub.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "hand-e1", "kill").rc === 0, `E OK: kill handoff submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => journalEvents(sd, "hand-e1").some((e) => e.event === "handoff-begin") && counter(sd).length === 1,
    60_000, "handoff begun, child counter recorded, slow exec running");
  check(saw, `E OK: handoff begun before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "hand-e1") !== "done") drv2 = drive(sd);
  const r = result(sd, "hand-e1");
  check(drv2.rc === 0 && queueStatus(sd, "hand-e1") === "done" &&
    String(r.value).startsWith("kill:slow-done:hand-e1|returned:true") && counter(sd).length === 1,
    `E OK: restart resumes same child exactly once, return proven (value=${r.value} counter=${counter(sd).length} err=${drv2.err.slice(0, 200)})`);
  const ev = journalEvents(sd, "hand-e1").filter((e) => String(e.event).startsWith("handoff-"));
  check(ev.filter((e) => e.event === "handoff-begin").length === 1 &&
    ev.filter((e) => e.event === "handoff-return").length === 1,
    `E OK: begin/return journaled exactly once across kill`);
}

// ---------------------------------------------------------------- F. namespace
{
  const sd = stateDirFor("ns");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const r = runMode(sd, "hand-f1", "basic", { namespace: "proj-a" });
  const cross = cli(["query", "hand-f1", "--state-dir", sd]);
  check(String(r.result?.value).startsWith("hello hand-f1") && cross.rc !== 0,
    `F OK: handoff at home namespace, parent invisible cross-namespace`);
}

// ---------------------------------------------------------------- G. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "hand-g1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "hand-g1") === "done" &&
    String(r.result?.value).startsWith("hello hand-g1 from researcher|returned:true"),
    `G OK: mock leg handoff + return (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
