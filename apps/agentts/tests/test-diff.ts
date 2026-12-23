#!/usr/bin/env bun
/**
 * Diff trap (PM sequence 2026-12-23f slice 5).
 *   A. Basic: added/removed/changed paths exact
 *      (nested/array), identical, root type-change,
 *      array shrink; journal + timeline + diff list.
 *   B. Hostile: oversized input, changes over
 *      maxChanges, missing side, bad maxChanges,
 *      secret key/name/field, unknown field refused
 *      named DiffRefusal, only clean diffs
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: diff, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the diff exactly once, diffs on.
 *   D. Mock leg: host-owned diff identical.
 *   DIFF_WORKDIR=<dir> bun tests/test-diff.ts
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
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-diff.ts");
const WORKDIR = process.env.DIFF_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "diff-"));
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
function diffEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["diff-computed"].includes(e.event));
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
  const r = runMode(sd, "diff-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "diff-a1") === "done" &&
    lines.includes('cfg:total=6:+2/-1/~3:identical=false:[changed $.count:1->"one";added $.fresh:null->{"nested":[1]};removed $.gone:true->null;changed $.user.age:30->31;changed $.user.tags[1]:"b"->"c";added $.user.tags[2]:null->"d"]') &&
    lines.includes("cfg:total=0:+0/-0/~0:identical=true:[]") &&
    lines.includes('cfg:total=1:+0/-0/~1:identical=false:[changed $:{"a":1}->[1,2]]') &&
    lines.includes("cfg:total=2:+0/-2/~0:identical=false:[removed $[1]:2->null;removed $[2]:3->null]"),
    `A OK: added/removed/changed paths exact, identical, type-change, array shrink (${lines.slice(0, 800)} ${r.err.slice(0, 200)})`);
  const ev = diffEvents(sd, "diff-a1");
  check(ev.length === 4 && ev[0].total === 6 && ev[0].added === 2 &&
    ev[0].removed === 1 && ev[0].changed === 3 &&
    ev[0].changes[3].path === "$.user.age",
    `A OK: diff-computed journaled with change list + counts (${ev.length} events)`);
  const tl = cli(["timeline", "diff-a1", "--state-dir", sd]);
  check(tl.out.includes('diff "cfg" 6 changes (+2 -1 ~3): changed $.count, added $.fresh, removed $.gone'),
    `A OK: timeline names the diff in plain words`);
  const list = cli(["diff", "list", "diff-a1", "--name", "cfg", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.diff.length === 4 &&
    parsed.diff.every((e: any) => e.name === "cfg"),
    `A OK: diff list --name --json queries the diffs`);
  const plain = cli(["diff", "list", "diff-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('diff "cfg" 6 changes (+2 -1 ~3)') &&
    plain.out.includes("changed $.user.age"),
    `A OK: diff list names the changes in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "diff-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("oversized-input DiffRefusal") && lines.includes("oversized") &&
    lines.includes("too-many-changes DiffRefusal") && lines.includes("over maxChanges 2") &&
    lines.includes("missing-after DiffRefusal") &&
    lines.includes("bad-max-changes DiffRefusal") &&
    lines.includes("secret-key-before DiffRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-key-after DiffRefusal") &&
    lines.includes("secret-name DiffRefusal") &&
    lines.includes("secret-field DiffRefusal") &&
    lines.includes("unknown-field DiffRefusal") &&
    lines.includes("clean cfg:total=1:+0/-0/~1:identical=false:[changed $.a:1->2]"),
    `B OK: oversized/secret/hostile specs refused named, clean diff intact (${lines.slice(0, 1600)})`);
  check(diffEvents(sd, "diff-b1").length === 2,
    `B OK: only the clean diffs journaled (${diffEvents(sd, "diff-b1").length})`);
  const d = runMode(sd, "diff-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DiffRefusal") &&
    dlines.includes("direct-secret DiffRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-oversized DiffRefusal") && dlines.includes("oversized") &&
    dlines.includes("clean cfg:total=1") &&
    diffEvents(sd, "diff-b2").length === 2,
    `B OK: direct trap() garbage + oversized get the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "diff-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => diffEvents(sd, "diff-c1").length >= 1 &&
      queueStatus(sd, "diff-c1") === "held",
    60_000, "diff computed, run held at gate");
  check(saw, `C OK: diff computed before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "diff-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "diff-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "diff-c1");
  const ev = diffEvents(sd, "diff-c1");
  check(drv2.rc === 0 && queueStatus(sd, "diff-c1") === "done" &&
    String(r.value).includes("kill:yes:cfg:total=2:+1/-0/~1") &&
    ev.length === 2 && ev[0].total === 6 && ev[1].total === 2,
    `C OK: SIGKILL cross-shift replay diff exactly once, diffs on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "diff-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "diff-d1") === "done" &&
    String(r.result?.value).includes("mock:cfg:total=6:+2/-1/~3"),
    `D OK: mock leg — host-owned diff identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
