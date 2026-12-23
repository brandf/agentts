#!/usr/bin/env bun
/**
 * Context compaction trap (PM sequence 2026-12-23b slice 6).
 *   A. Compact: extractive summary + kept tail, original
 *      hash, journal sizes only, timeline; retrieveContext
 *      returns the exact original; CLI context list/get.
 *   B. Idempotent: second compact same hash, stored once;
 *      namespace-scoped store (cross get refused).
 *   C. Hostile: bad role/empty/bad maxChars/traversal hash/
 *      unknown hash/direct unknown field ContextRefusal,
 *      clean after; corrupt store fails closed on get.
 *   D. Cross-shift: compact, SIGKILL in slow exec, restart
 *      retrieves exact original exactly once effect.
 *   E. Mock leg.
 *   CONTEXT_COMPACTION_WORKDIR=<dir> bun tests/test-context-compaction.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-context-compaction.ts");
const WORKDIR = process.env.CONTEXT_COMPACTION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "context-compaction-"));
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


// ---------------------------------------------------------------- A. compact + retrieve
{
  const sd = stateDirFor("compact");
  const r = runMode(sd, "ctx-a1", "compact");
  check(queueStatus(sd, "ctx-a1") === "done" &&
    String(r.result?.value).startsWith("compact:hash64:msgs5:") &&
    String(r.result?.value).endsWith("exacttrue"),
    `A OK: compaction summary + exact original retrieval (${r.result?.value} ${r.err.slice(0, 150)})`);
  const lines = (r.result?.lines ?? []).join("\n");
  check(lines.includes("system: You are a careful planner.") &&
    lines.includes("user: Plan the migration.") && lines.includes("kept:user,assistant"),
    `A OK: extractive summary first sentences + kept tail verbatim`);
  const ev = journalEvents(sd, "ctx-a1").filter((e) => e.event === "context-compacted");
  check(ev.length === 1 && typeof ev[0].originalHash === "string" &&
    !JSON.stringify(ev[0]).includes("Postgres"),
    `A OK: context-compacted journaled hash+sizes, no content`);
  const hash = ev[0].originalHash;
  const list = cli(["context", "list", "--json", "--state-dir", sd]);
  check(JSON.parse(list.out).contexts.length === 1 &&
    JSON.parse(list.out).contexts[0].originalHash === hash,
    `A OK: CLI context list names stored original`);
  const get = cli(["context", "get", hash, "--state-dir", sd]);
  check(get.rc === 0 && get.out.includes("freeze window is Sunday"),
    `A OK: CLI context get returns exact original`);
  const tl = cli(["timeline", "ctx-a1", "--state-dir", sd]);
  check(tl.out.includes("compacted context"), `A OK: timeline names compaction`);
  // B. idempotent + namespace scope
  const again = runMode(sd, "ctx-a2", "compact");
  const list2 = cli(["context", "list", "--json", "--state-dir", sd]);
  check(String(again.result?.value).endsWith("exacttrue") &&
    JSON.parse(list2.out).contexts.length === 1,
    `B OK: same messages compact to same hash, stored once`);
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const cross = cli(["context", "get", hash, "--namespace", "proj-a", "--state-dir", sd]);
  check(cross.rc === 1 && cross.err.includes("no stored original"),
    `B OK: context store namespace-scoped, cross get refused`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "ctx-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-role ContextRefusal") &&
    lines.includes("empty ContextRefusal") &&
    lines.includes("bad-maxchars ContextRefusal") &&
    lines.includes("traversal-hash ContextRefusal") &&
    lines.includes("unknown-hash ContextRefusal") &&
    lines.includes("direct-unknown-field ContextRefusal") &&
    lines.includes("clean msgs5 kept0"),
    `C OK: hostile compaction refused named, clean after (${lines.slice(0, 400)})`);
  const sd2 = stateDirFor("corrupt");
  const hash = "a".repeat(64);
  fs.mkdirSync(path.join(sd2, "context", "default"), { recursive: true });
  fs.writeFileSync(path.join(sd2, "context", "default", `${hash}.json`), "{nope");
  const corrupt = cli(["context", "get", hash, "--state-dir", sd2]);
  check(corrupt.rc === 1 && corrupt.err.includes("corrupt"),
    `C OK: corrupt context store fails closed`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "ctx-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => journalEvents(sd, "ctx-d1").some((e) => e.event === "context-compacted"),
    60_000, "compaction journaled, slow exec running");
  await sleep(1000);
  check(saw, `D OK: compacted before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "ctx-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "ctx-d1");
  check(drv2.rc === 0 && queueStatus(sd, "ctx-d1") === "done" &&
    String(r.value).startsWith("kill:msgs5:slow-done") && counter(sd).length === 1,
    `D OK: restart retrieves exact original, exactly once (value=${r.value} counter=${counter(sd).length})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "ctx-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "ctx-e1") === "done" && String(r.result?.value).endsWith("exacttrue"),
    `E OK: mock leg compaction + retrieval (${r.err.slice(0, 150)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
