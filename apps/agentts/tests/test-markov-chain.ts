#!/usr/bin/env bun
/**
 * markov-chain trap (PM sequence 2026-12-23t slice 5).
 *   A. Basic: exact sequence;
 *      journal + timeline + markov-chain list.
 *   B. Hostile: bad-op, duplicate-transition, unknown-state, predict-empty, bad-count, steps-on-add, secret-name, secret-field, unknown-field
 *      refused named MarkovChainRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned markov-chain same.
 *   MARKOV_CHAIN_WORKDIR=<dir> bun tests/test-markov-chain.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-markov-chain.ts");
const WORKDIR = process.env.MARKOV_CHAIN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "markov-chain-"));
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
function trapEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["markov-chain-transition-added", "markov-chain-predicted", "markov-chain-status"].includes(e.event));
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
  const r = runMode(sd, "markov-chain-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "markov-chain-a1") === "done" &&
    lines.includes("weather:add-transition:transition-added:key=sunny>sunny:3:value=1:items=sunny>sunny:3:total=1:count=0:changed=1") &&
    lines.includes("weather:predict:predicted:key=sunny:value=0.75:items=rainy=0.25,sunny=0.75:total=4:count=1:changed=1:transitions=sunny>sunny:3;sunny>rainy:1;rainy>sunny:1;rainy>rainy:1:predictions=sunny+1:rainy=0.25;sunny=0.75") &&
    lines.includes("weather:status:status:key=transitions:value=4:items=sunny>sunny:3,sunny>rainy:1,rainy>sunny:1,rainy>rainy:1:total=4:count=1:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "markov-chain-a1");
  check(ev.length === 6,
    `A OK: markov-chain events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "markov-chain-a1", "--state-dir", sd]);
  check(tl.out.includes('markov-chain "weather" transition-added key=sunny>sunny:3 total=1 count=0'),
    `A OK: timeline names the markov-chain in plain words`);
  const list = cli(["markov-chain", "list", "markov-chain-a1", "--name", "weather", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["markov-chain"].length === 6 &&
    parsed["markov-chain"].every((e: any) => e.name === "weather"),
    `A OK: markov-chain list --name --json queries records`);
  const plain = cli(["markov-chain", "list", "markov-chain-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('markov-chain "weather" add-transition transition-added key=sunny>sunny:3 total=1 count=0 changed=1'),
    `A OK: markov-chain list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "markov-chain-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op MarkovChainRefusal") &&
    lines.includes("duplicate-transition MarkovChainRefusal") &&
    lines.includes("unknown-state MarkovChainRefusal") &&
    lines.includes("predict-empty MarkovChainRefusal") &&
    lines.includes("bad-count MarkovChainRefusal") &&
    lines.includes("steps-on-add MarkovChainRefusal") &&
    lines.includes("secret-name MarkovChainRefusal") &&
    lines.includes("secret-field MarkovChainRefusal") &&
    lines.includes("unknown-field MarkovChainRefusal") &&
    lines.includes("duplicate transition") &&
    lines.includes("unknown state") &&
    lines.includes("secret-named") &&
    lines.includes("clean weather:predict:predicted:key=sunny:value=0.75:items=rainy=0.25,sunny=0.75:total=2:count=1:changed=1"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "markov-chain-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "markov-chain-b1").length})`);
  const d = runMode(sd, "markov-chain-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage MarkovChainRefusal") &&
    dlines.includes("direct-secret MarkovChainRefusal") &&
    dlines.includes("direct-count-garbage MarkovChainRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean weather:status:status:key=transitions:value=1:items=sunny>rainy:1:total=1:count=0:changed=0") &&
    trapEvents(sd, "markov-chain-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "markov-chain-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "markov-chain-c1").length >= 2 &&
      queueStatus(sd, "markov-chain-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "markov-chain-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "markov-chain-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "markov-chain-c1");
  const ev = trapEvents(sd, "markov-chain-c1");
  check(drv2.rc === 0 && queueStatus(sd, "markov-chain-c1") === "done" &&
    String(r.value).includes('kill:yes:weather:predict:predicted:key=sunny:value=0.75:items=rainy=0.25,sunny=0.75:total=2:count=1:changed=1') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "markov-chain-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "markov-chain-d1") === "done" &&
    String(r.result?.value).includes('mock:weather:add-transition:transition-added:key=sunny>sunny:3:value=1'),
    `D OK: mock leg — host-owned markov-chain identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
