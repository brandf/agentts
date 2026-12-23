#!/usr/bin/env bun
/**
 * Aggregation trap (PM sequence 2026-12-23g slice 3).
 *   A. Basic: sum/count/min/max/avg exact, ties keep
 *      first item, single item, fractions; journal +
 *      timeline + aggregation list query.
 *   B. Hostile: empty/duplicate/oversized items,
 *      non-numeric/oversized values, secret name/
 *      item/field, unknown field refused named
 *      AggregationRefusal, only clean aggregations
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: aggregate, park at a gate;
 *      driver SIGKILLed; gate answered while dead;
 *      restart replays exactly once, aggregates on.
 *   D. Mock leg: host-owned aggregation identical.
 *   AGGREGATION_WORKDIR=<dir> bun tests/test-aggregation.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-aggregation.ts");
const WORKDIR = process.env.AGGREGATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "aggregation-"));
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
function aggregationEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["aggregation-computed"].includes(e.event));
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
  const r = runMode(sd, "aggregation-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "aggregation-a1") === "done" &&
    lines.includes("scores:count=4:sum=55:min=-5:max=30:avg=13.75:minItem=delta:maxItem=charlie") &&
    lines.includes("scores:count=4:sum=16:min=1:max=7:avg=4:minItem=golf:maxItem=echo") &&
    lines.includes("single:count=1:sum=42:min=42:max=42:avg=42:minItem=india:maxItem=india") &&
    lines.includes("scores:count=2:sum=5:min=2.5:max=2.5:avg=2.5"),
    `A OK: aggregates exact incl. ties, negatives, fractions (${lines.slice(0, 900)} ${r.err.slice(0, 200)})`);
  const ev = aggregationEvents(sd, "aggregation-a1");
  check(ev.length === 4 && ev[0].sum === 55 && ev[0].avg === 13.75 &&
    JSON.stringify(ev[0].itemNames) === JSON.stringify(["alpha", "bravo", "charlie", "delta"]) &&
    typeof ev[0].itemsHash === "string" && ev[0].itemsHash.length === 64 &&
    ev[0].items === undefined,
    `A OK: aggregation-computed journaled with aggregates + items hash, never raw items (${ev.length} events)`);
  const tl = cli(["timeline", "aggregation-a1", "--state-dir", sd]);
  check(tl.out.includes('aggregation "scores" count=4 sum=55 min=-5 max=30 avg=13.75'),
    `A OK: timeline names the aggregation in plain words`);
  const list = cli(["aggregation", "list", "aggregation-a1", "--name", "scores", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.aggregation.length === 3 &&
    parsed.aggregation.every((e: any) => e.name === "scores"),
    `A OK: aggregation list --name --json queries the aggregates`);
  const plain = cli(["aggregation", "list", "aggregation-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('aggregation "scores" count=4 sum=55 min=-5 max=30 avg=13.75'),
    `A OK: aggregation list names aggregates in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "aggregation-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-items AggregationRefusal") && lines.includes("empty") &&
    lines.includes("duplicate-item AggregationRefusal") &&
    lines.includes("oversized-items AggregationRefusal") &&
    lines.includes("non-numeric AggregationRefusal") && lines.includes("non-numeric") &&
    lines.includes("oversized-value AggregationRefusal") &&
    lines.includes("bad-item-name AggregationRefusal") &&
    lines.includes("secret-item AggregationRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name AggregationRefusal") &&
    lines.includes("secret-field AggregationRefusal") &&
    lines.includes("unknown-field AggregationRefusal") &&
    lines.includes("clean scores:count=2:sum=40:min=10:max=30:avg=20"),
    `B OK: hostile specs refused named, clean aggregation intact (${lines.slice(0, 1800)})`);
  check(aggregationEvents(sd, "aggregation-b1").length === 2,
    `B OK: only the clean aggregations journaled (${aggregationEvents(sd, "aggregation-b1").length})`);
  const d = runMode(sd, "aggregation-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage AggregationRefusal") &&
    dlines.includes("direct-secret AggregationRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-nan JsonBoundaryError") &&
    dlines.includes("clean scores:count=2:sum=40") &&
    aggregationEvents(sd, "aggregation-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "aggregation-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => aggregationEvents(sd, "aggregation-c1").length >= 1 &&
      queueStatus(sd, "aggregation-c1") === "held",
    60_000, "aggregated, run held at gate");
  check(saw, `C OK: aggregated before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "aggregation-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "aggregation-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "aggregation-c1");
  const ev = aggregationEvents(sd, "aggregation-c1");
  check(drv2.rc === 0 && queueStatus(sd, "aggregation-c1") === "done" &&
    String(r.value).includes("kill:yes:scores:count=1:sum=5") &&
    ev.length === 2 && ev[0].sum === 30 && ev[1].sum === 5,
    `C OK: SIGKILL cross-shift replay aggregation exactly once, aggregates on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "aggregation-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "aggregation-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:scores:count=4:sum=55:min=-5:max=30:avg=13.75"),
    `D OK: mock leg — host-owned aggregation identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
