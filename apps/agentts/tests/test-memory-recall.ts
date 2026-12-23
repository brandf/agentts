#!/usr/bin/env bun
/**
 * Memory-recall trap (PM sequence 2026-12-23d slice 2).
 *   A. Cross-run: remember in run 1, recall in run 2 with
 *      provenance (key/score/source run), journal
 *      memory-remembered/-recalled, timeline plain words;
 *      recall-all ranks both memories.
 *   B. Namespace: memories invisible cross-namespace
 *      (recall empty, memory list empty); list --json in
 *      the owning namespace names both with provenance.
 *   C. Hostile: bad op / empty text+query / secret key /
 *      bad tags / op-mismatched fields / bad topK /
 *      secret+unknown field / duplicate key refused named
 *      MemoryRefusal, only the clean memory stored;
 *      direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      remember+recall; restart same hits, memory stored
 *      exactly once, events journaled once.
 *   E. Mock leg: host-owned remember+recall identical.
 *   MEMORY_RECALL_WORKDIR=<dir> bun tests/test-memory-recall.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-memory-recall.ts");
const WORKDIR = process.env.MEMORY_RECALL_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "memory-recall-"));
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
function memoryEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("memory-"));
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


// ---------------------------------------------------------------- A. cross-run
{
  const sd = stateDirFor("basic");
  const w = runMode(sd, "mem-a1", "remember");
  check(queueStatus(sd, "mem-a1") === "done" && w.result?.value === "remembered:deploy-plan,lunch",
    `A OK: two memories remembered (${w.result?.value} ${w.err.slice(0, 200)})`);
  const ev = memoryEvents(sd, "mem-a1");
  check(ev.length === 2 && ev.every((e) => e.event === "memory-remembered") &&
    ev[0].key === "deploy-plan" && typeof ev[0].textHash === "string" &&
    !JSON.stringify(ev).includes("rollback plan for"),
    `A OK: memory-remembered journaled with hash, no memory text`);
  const r = runMode(sd, "mem-a2", "recall");
  check(String(r.result?.value).includes("hits=deploy-plan@1.00:from=mem-a1") &&
    String(r.result?.value).includes("text=deploy rollback plan for the friday release"),
    `A OK: cross-run recall returns hit with provenance (${r.result?.value})`);
  const rev = memoryEvents(sd, "mem-a2");
  check(rev.length === 1 && rev[0].event === "memory-recalled" &&
    rev[0].hits[0].runId === "mem-a1" && rev[0].hits[0].score === 1,
    `A OK: memory-recalled journaled with hit id + source run + score`);
  const tl = cli(["timeline", "mem-a2", "--state-dir", sd]);
  check(tl.out.includes("memory recalled — 1 hit(s)") && tl.out.includes("from run mem-a1"),
    `A OK: timeline names recalled memory provenance in plain words`);
  const all = runMode(sd, "mem-a3", "recall-all");
  check(String(all.result?.value).includes("hits=deploy-plan@1.00:from=mem-a1,lunch@0.50:from=mem-a1"),
    `A OK: recall-all ranks by token overlap (${all.result?.value})`);
}

// ---------------------------------------------------------------- B. namespace
{
  const sd = stateDirFor("ns");
  runMode(sd, "mem-b1", "remember");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const cross = runMode(sd, "mem-b2", "recall", { namespace: "proj-a" });
  check(String(cross.result?.value).includes("hits=:") &&
    String(cross.result?.value).includes("text=none"),
    `B OK: no cross-namespace leak — proj-a recalls nothing (${cross.result?.value} ${cross.err.slice(0, 200)})`);
  const crossList = cli(["memory", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(crossList.out).memories.length === 0,
    `B OK: memory list empty in proj-a`);
  const list = cli(["memory", "list", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.memories.length === 2 &&
    parsed.memories[0].key === "deploy-plan" && parsed.memories[0].runId === "mem-b1",
    `B OK: memory list names both memories with provenance`);
  const badFlag = cli(["memory", "list", "--bogus", "1", "--state-dir", sd]);
  check(badFlag.rc === 1 && badFlag.err.includes("unknown flag"),
    `B OK: memory list unknown flag refused named`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "mem-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op MemoryRefusal") &&
    lines.includes("empty-text MemoryRefusal") &&
    lines.includes("secret-key MemoryRefusal") && lines.includes("secret-named") &&
    lines.includes("bad-tags MemoryRefusal") &&
    lines.includes("remember-with-query MemoryRefusal") &&
    lines.includes("empty-query MemoryRefusal") &&
    lines.includes("bad-topk MemoryRefusal") &&
    lines.includes("recall-with-text MemoryRefusal") &&
    lines.includes("secret-field MemoryRefusal") &&
    lines.includes("unknown-field MemoryRefusal") &&
    lines.includes("duplicate-key MemoryRefusal") && lines.includes("unique") &&
    lines.includes("clean hits=hostile-mem@1.00:from=mem-c1"),
    `C OK: hostile specs refused named, clean memory intact (${lines.slice(0, 700)})`);
  const list = cli(["memory", "list", "--json", "--state-dir", sd]);
  check(JSON.parse(list.out).memories.length === 1,
    `C OK: only the clean memory stored`);
  const d = runMode(sd, "mem-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage MemoryRefusal") &&
    dlines.includes("direct-secret MemoryRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-op MemoryRefusal") &&
    dlines.includes("clean key=direct-mem"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "mem-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => memoryEvents(sd, "mem-d1").some((e) => e.event === "memory-recalled"),
    60_000, "remember+recall journaled, slow exec running");
  check(saw, `D OK: remember + recall journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "mem-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "mem-d1");
  const ev = memoryEvents(sd, "mem-d1");
  const list = cli(["memory", "list", "--json", "--state-dir", sd]);
  check(drv2.rc === 0 && queueStatus(sd, "mem-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:hits=kill-mem@1.00:from=mem-d1") &&
    ev.filter((e) => e.event === "memory-remembered").length === 1 &&
    ev.filter((e) => e.event === "memory-recalled").length === 1 &&
    JSON.parse(list.out).memories.length === 1,
    `D OK: SIGKILL restart same hits exactly once, memory stored once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "mem-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "mem-e1") === "done" &&
    String(r.result?.value).includes("hits=mock-mem@1.00:from=mem-e1"),
    `E OK: mock leg — host-owned remember+recall identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
