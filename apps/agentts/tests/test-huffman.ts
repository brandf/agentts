#!/usr/bin/env bun
/**
 * huffman trap (PM sequence 2026-12-23p slice 3).
 *   A. Basic: exact sequence;
 *      journal + timeline + huffman list.
 *   B. Hostile: bad-op, duplicate-symbol, zero-freq, build-single, unknown-symbol, freq-on-build, secret-name, secret-field, unknown-field
 *      refused named HuffmanRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned huffman same.
 *   HUFFMAN_WORKDIR=<dir> bun tests/test-huffman.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-huffman.ts");
const WORKDIR = process.env.HUFFMAN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "huffman-"));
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
  return journalEvents(sd, runId).filter((e) => ["huffman-symbol-added", "huffman-built", "huffman-status"].includes(e.event));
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
  const r = runMode(sd, "huffman-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "huffman-a1") === "done" &&
    lines.includes("vocab:add-symbol:added:key=a:value=5:items=a:total=1:count=0:changed=1:symbols=a:5:codes=-") &&
    lines.includes("vocab:build:built:key=-:value=25:items=a:0,b:110,c:1110,d:1111,e:10:total=5:count=5:changed=5:symbols=a:5;b:2;c:1;d:1;e:3:codes=a:0;b:110;c:1110;d:1111;e:10") &&
    lines.includes("vocab:status:status:key=c:value=1:items=c:1110:total=5:count=5:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "huffman-a1");
  check(ev.length === 7,
    `A OK: huffman events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "huffman-a1", "--state-dir", sd]);
  check(tl.out.includes('huffman "vocab" symbol-added key=a total=1 count=0'),
    `A OK: timeline names the huffman in plain words`);
  const list = cli(["huffman", "list", "huffman-a1", "--name", "vocab", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.huffman.length === 7 &&
    parsed.huffman.every((e: any) => e.name === "vocab"),
    `A OK: huffman list --name --json queries records`);
  const plain = cli(["huffman", "list", "huffman-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('huffman "vocab" add-symbol added key=a total=1 count=0 changed=1'),
    `A OK: huffman list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "huffman-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op HuffmanRefusal") &&
    lines.includes("duplicate-symbol HuffmanRefusal") &&
    lines.includes("zero-freq HuffmanRefusal") &&
    lines.includes("build-single HuffmanRefusal") &&
    lines.includes("unknown-symbol HuffmanRefusal") &&
    lines.includes("freq-on-build HuffmanRefusal") &&
    lines.includes("secret-name HuffmanRefusal") &&
    lines.includes("secret-field HuffmanRefusal") &&
    lines.includes("unknown-field HuffmanRefusal") &&
    lines.includes("duplicate symbol") &&
    lines.includes("at least two symbols") &&
    lines.includes("unknown symbol") &&
    lines.includes("secret-named") &&
    lines.includes("clean vocab:build:built:key=-:value=7:items=a:1,b:0:total=2:count=2:changed=2:symbols=a:5;b:2:codes=a:1;b:0"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "huffman-b1").length === 3,
    `B OK: only the clean records journaled (${trapEvents(sd, "huffman-b1").length})`);
  const d = runMode(sd, "huffman-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage HuffmanRefusal") &&
    dlines.includes("direct-secret HuffmanRefusal") &&
    dlines.includes("direct-freq-garbage HuffmanRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean vocab:status:status:key=a:value=5:items=a:5:total=1:count=0:changed=0:symbols=a:5:codes=-") &&
    trapEvents(sd, "huffman-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "huffman-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "huffman-c1").length >= 1 &&
      queueStatus(sd, "huffman-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "huffman-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "huffman-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "huffman-c1");
  const ev = trapEvents(sd, "huffman-c1");
  check(drv2.rc === 0 && queueStatus(sd, "huffman-c1") === "done" &&
    String(r.value).includes('kill:yes:vocab:build:built:key=-:value=7:items=a:1,b:0:total=2:count=2:changed=2:symbols=a:5;b:2:codes=a:1;b:0') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "huffman-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "huffman-d1") === "done" &&
    String(r.result?.value).includes('mock:vocab:add-symbol:added:key=a:value=5:items=a:total=1:count=0:changed=1:symbols=a:5:codes=-'),
    `D OK: mock leg — host-owned huffman identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
