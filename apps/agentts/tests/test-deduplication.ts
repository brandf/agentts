#!/usr/bin/env bun
/**
 * Deduplication trap (PM sequence 2026-12-23g slice 1).
 *   A. Basic: first occurrence passes, duplicates
 *      suppressed named, bounded window evicts oldest
 *      and an evicted item passes again; journal +
 *      timeline + deduplication list query.
 *   B. Hostile: bad item/window, window drift,
 *      secret name/item/field, unknown field refused
 *      named DeduplicationRefusal, only clean items
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: dedupe, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the decision exactly once, dedupes on.
 *   D. Mock leg: host-owned deduplication identical.
 *   DEDUPLICATION_WORKDIR=<dir> bun tests/test-deduplication.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-deduplication.ts");
const WORKDIR = process.env.DEDUPLICATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "deduplication-"));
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
function deduplicationEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["deduplication-seen", "deduplication-duplicate"].includes(e.event));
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
  const r = runMode(sd, "deduplication-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "deduplication-a1") === "done" &&
    lines.includes("inbox:alpha:dup=false:seen=1:dups=0:total=1:window=256:evicted=null:idx=0") &&
    lines.includes("inbox:bravo:dup=false:seen=2") &&
    lines.includes("inbox:alpha:dup=true:seen=2:dups=1:total=3") &&
    lines.includes("inbox:charlie:dup=false:seen=3") &&
    lines.includes("inbox:bravo:dup=true:seen=3:dups=2:total=5") &&
    lines.includes("small:zulu:dup=false:seen=2:dups=0:total=3:window=2:evicted=xray") &&
    lines.includes("small:xray:dup=false:seen=2:dups=0:total=4:window=2:evicted=yankee"),
    `A OK: first passes, duplicates suppressed, window eviction exact (${lines.slice(0, 900)} ${r.err.slice(0, 200)})`);
  const ev = deduplicationEvents(sd, "deduplication-a1");
  check(ev.length === 9 && ev[0].event === "deduplication-seen" &&
    ev[2].event === "deduplication-duplicate" && ev[2].item === "alpha" &&
    ev[6].evicted === null && ev[7].evicted === "xray",
    `A OK: deduplication-seen/-duplicate journaled per decision (${ev.length} events)`);
  const tl = cli(["timeline", "deduplication-a1", "--state-dir", sd]);
  check(tl.out.includes('deduplication "inbox" alpha first seen') &&
    tl.out.includes('deduplication "inbox" alpha duplicate suppressed'),
    `A OK: timeline names the deduplication in plain words`);
  const list = cli(["deduplication", "list", "deduplication-a1", "--name", "inbox", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.deduplication.length === 5 &&
    parsed.deduplication.every((e: any) => e.name === "inbox"),
    `A OK: deduplication list --name --json queries the decisions`);
  const plain = cli(["deduplication", "list", "deduplication-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('deduplication "inbox" alpha seen (seen=1/256)') &&
    plain.out.includes('deduplication "inbox" alpha duplicate'),
    `A OK: deduplication list names decisions in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "deduplication-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-item DeduplicationRefusal") &&
    lines.includes("empty-item DeduplicationRefusal") &&
    lines.includes("window-zero DeduplicationRefusal") &&
    lines.includes("window-oversized DeduplicationRefusal") &&
    lines.includes("window-drift DeduplicationRefusal") && lines.includes("drifts") &&
    lines.includes("secret-item DeduplicationRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name DeduplicationRefusal") &&
    lines.includes("secret-field DeduplicationRefusal") &&
    lines.includes("unknown-field DeduplicationRefusal") &&
    lines.includes("clean inbox:alpha:dup=true"),
    `B OK: hostile specs refused named, clean dedupe intact (${lines.slice(0, 1600)})`);
  check(deduplicationEvents(sd, "deduplication-b1").length === 2,
    `B OK: only the clean items journaled (${deduplicationEvents(sd, "deduplication-b1").length})`);
  const d = runMode(sd, "deduplication-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DeduplicationRefusal") &&
    dlines.includes("direct-secret DeduplicationRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-window DeduplicationRefusal") &&
    dlines.includes("clean inbox:alpha:dup=true") &&
    deduplicationEvents(sd, "deduplication-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "deduplication-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => deduplicationEvents(sd, "deduplication-c1").length >= 1 &&
      queueStatus(sd, "deduplication-c1") === "held",
    60_000, "deduped, run held at gate");
  check(saw, `C OK: deduped before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "deduplication-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "deduplication-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "deduplication-c1");
  const ev = deduplicationEvents(sd, "deduplication-c1");
  check(drv2.rc === 0 && queueStatus(sd, "deduplication-c1") === "done" &&
    String(r.value).includes("kill:yes:inbox:alpha:dup=true") &&
    String(r.value).includes("inbox:bravo:dup=false") &&
    ev.length === 3 && ev[1].event === "deduplication-duplicate",
    `C OK: SIGKILL cross-shift replay deduplication exactly once, dedupes on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "deduplication-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "deduplication-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:inbox:alpha:dup=false:seen=1"),
    `D OK: mock leg — host-owned deduplication identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
