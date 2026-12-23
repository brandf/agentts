#!/usr/bin/env bun
/**
 * Sampling trap (PM sequence 2026-12-23f slice 4).
 *   A. Basic: seed-1 draw pinned exact, same
 *      seed+items under another name identical,
 *      full draw permutation, count 0, seed-2
 *      differs; journal + timeline + sampling list.
 *   B. Hostile: duplicate/empty/oversized items,
 *      count out of range, bad seed/item, secret
 *      item+name+field, unknown field refused named
 *      SamplingRefusal, only clean draws journaled;
 *      direct-trap garbage same.
 *   C. Cross-shift: draw, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the sample exactly once, same sample
 *      drawn again after the gate.
 *   D. Mock leg: host-owned sampling identical.
 *   SAMPLING_WORKDIR=<dir> bun tests/test-sampling.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-sampling.ts");
const WORKDIR = process.env.SAMPLING_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "sampling-"));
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
function samplingEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["sampling-sampled"].includes(e.event));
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
  const r = runMode(sd, "sampling-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "sampling-a1") === "done" &&
    lines.includes("draw:seed=seed-1:count=3:sample=[golf,foxtrot,delta]:algo=sha256-mulberry32-fisher-yates-v1") &&
    lines.includes("other-name:seed=seed-1:count=3:sample=[golf,foxtrot,delta]") &&
    lines.includes("draw:seed=seed-1:count=8:sample=[golf,foxtrot,delta,alpha,bravo,hotel,echo,charlie]") &&
    lines.includes("draw:seed=seed-1:count=0:sample=[]") &&
    lines.includes("draw:seed=seed-2:count=3:sample=[foxtrot,echo,delta]"),
    `A OK: sample pinned exact, same seed+items same sample across names, full permutation, count 0, seed changes draw (${lines.slice(0, 700)} ${r.err.slice(0, 200)})`);
  const ev = samplingEvents(sd, "sampling-a1");
  check(ev.length === 5 &&
    JSON.stringify(ev[0].sample) === JSON.stringify(["golf", "foxtrot", "delta"]) &&
    ev[0].algorithm === "sha256-mulberry32-fisher-yates-v1" &&
    typeof ev[0].sampleHash === "string" && ev[0].sampleHash.length === 64,
    `A OK: sampling-sampled journaled with seed/sample/algorithm/hash (${ev.length} events)`);
  const tl = cli(["timeline", "sampling-a1", "--state-dir", sd]);
  check(tl.out.includes('sampling "draw" seed=seed-1 drew 3: [golf, foxtrot, delta]'),
    `A OK: timeline names the sample in plain words`);
  const list = cli(["sampling", "list", "sampling-a1", "--name", "draw", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.sampling.length === 4 &&
    parsed.sampling.every((e: any) => e.name === "draw"),
    `A OK: sampling list --name --json queries the samples`);
  const plain = cli(["sampling", "list", "sampling-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('sampling "draw" seed=seed-1 count=3 sample=[golf,foxtrot,delta]'),
    `A OK: sampling list names the sample in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "sampling-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("duplicate-items SamplingRefusal") && lines.includes("without replacement") &&
    lines.includes("empty-items SamplingRefusal") &&
    lines.includes("oversized-items SamplingRefusal") &&
    lines.includes("count-too-big SamplingRefusal") &&
    lines.includes("count-negative SamplingRefusal") &&
    lines.includes("bad-seed SamplingRefusal") &&
    lines.includes("bad-item SamplingRefusal") &&
    lines.includes("secret-item SamplingRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-name SamplingRefusal") &&
    lines.includes("secret-field SamplingRefusal") &&
    lines.includes("unknown-field SamplingRefusal") &&
    lines.includes("clean draw:seed=seed-1:count=3:sample=[golf,foxtrot,delta]"),
    `B OK: duplicate/count/hostile specs refused named, clean draw deterministic (${lines.slice(0, 1600)})`);
  check(samplingEvents(sd, "sampling-b1").length === 2,
    `B OK: only the clean draws journaled (${samplingEvents(sd, "sampling-b1").length})`);
  const d = runMode(sd, "sampling-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SamplingRefusal") &&
    dlines.includes("direct-secret SamplingRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-count SamplingRefusal") &&
    dlines.includes("clean draw:seed=seed-1:count=3:sample=[golf,foxtrot,delta]") &&
    samplingEvents(sd, "sampling-b2").length === 2,
    `B OK: direct trap() garbage + count get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "sampling-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => samplingEvents(sd, "sampling-c1").length >= 1 &&
      queueStatus(sd, "sampling-c1") === "held",
    60_000, "sample drawn, run held at gate");
  check(saw, `C OK: sample drawn before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "sampling-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "sampling-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "sampling-c1");
  const ev = samplingEvents(sd, "sampling-c1");
  check(drv2.rc === 0 && queueStatus(sd, "sampling-c1") === "done" &&
    String(r.value).includes("kill:yes:draw:seed=seed-1:count=3:sample=[golf,foxtrot,delta]") &&
    ev.length === 2 &&
    ev.every((e) => JSON.stringify(e.sample) ===
      JSON.stringify(["golf", "foxtrot", "delta"])),
    `C OK: SIGKILL cross-shift replay sample exactly once, same sample after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "sampling-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "sampling-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:draw:seed=seed-1:count=3:sample=[golf,foxtrot,delta]"),
    `D OK: mock leg — host-owned sampling identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
