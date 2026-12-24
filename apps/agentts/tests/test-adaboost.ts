#!/usr/bin/env bun
/**
 * adaboost trap (PM sequence 2026-12-23v slice 3).
 *   A. Basic: exact sequence;
 *      journal + timeline + adaboost list.
 *   B. Hostile: bad-op, duplicate-id, classify-before-train, perfect-stump, random-stump, bad-rounds, rounds-on-classify, secret-name, secret-field, unknown-field
 *      refused named AdaboostRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned adaboost same.
 *   ADABOOST_WORKDIR=<dir> bun tests/test-adaboost.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-adaboost.ts");
const WORKDIR = process.env.ADABOOST_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "adaboost-"));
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
  return journalEvents(sd, runId).filter((e) => ["adaboost-example-added", "adaboost-trained", "adaboost-classified", "adaboost-status"].includes(e.event));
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
  const r = runMode(sd, "adaboost-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "adaboost-a1") === "done" &&
    lines.includes("clf:add-example:example-added:key=p1:value=1:items=p1:1:0:0:total=1:count=0:changed=1") &&
    lines.includes("clf:train:trained:key=rounds=3:value=3:items=x<=1.5:1/-1@0.346574,y<=1.5:1/-1@0.549306,y<=0.5:-1/1@0.346573:total=6:count=1:changed=1:examples=p1:1:0:0;p2:1:1:2;p3:1:2:1;n1:-1:0:2;n2:-1:2:0;n3:-1:3:3:models=rounds=3,stumps=x<=1.5:1/-1@0.346574|y<=1.5:1/-1@0.549306|y<=0.5:-1/1@0.346573") &&
    lines.includes("clf:classify:classified:key=label=1:value=1:items=label=1,score=0.549307:total=6:count=2:changed=1") &&
    lines.includes("clf:classify:classified:key=label=-1:value=-1:items=label=-1,score=-0.549307:total=6:count=3:changed=1") &&
    lines.includes("clf:status:status:key=examples:value=6:items=p1:1:0:0,p2:1:1:2,p3:1:2:1,n1:-1:0:2,n2:-1:2:0,n3:-1:3:3:total=6:count=3:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "adaboost-a1");
  check(ev.length === 10,
    `A OK: adaboost events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "adaboost-a1", "--state-dir", sd]);
  check(tl.out.includes('adaboost "clf" example-added key=p1 total=1 count=0'),
    `A OK: timeline names the adaboost in plain words`);
  const list = cli(["adaboost", "list", "adaboost-a1", "--name", "clf", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["adaboost"].length === 10 &&
    parsed["adaboost"].every((e: any) => e.name === "clf"),
    `A OK: adaboost list --name --json queries records`);
  const plain = cli(["adaboost", "list", "adaboost-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('adaboost "clf" add-example example-added key=p1 total=1 count=0 changed=1'),
    `A OK: adaboost list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "adaboost-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op AdaboostRefusal") &&
    lines.includes("duplicate-id AdaboostRefusal") &&
    lines.includes("classify-before-train AdaboostRefusal") &&
    lines.includes("perfect-stump AdaboostRefusal") &&
    lines.includes("random-stump AdaboostRefusal") &&
    lines.includes("bad-rounds AdaboostRefusal") &&
    lines.includes("rounds-on-classify AdaboostRefusal") &&
    lines.includes("secret-name AdaboostRefusal") &&
    lines.includes("secret-field AdaboostRefusal") &&
    lines.includes("unknown-field AdaboostRefusal") &&
    lines.includes("duplicate id") &&
    lines.includes("classify before train") &&
    lines.includes("perfect stump") &&
    lines.includes("random stump") &&
    lines.includes("secret-named") &&
    lines.includes("clean clf:status:status:key=examples:value=4"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "adaboost-b1").length === 7,
    `B OK: only the clean records journaled (${trapEvents(sd, "adaboost-b1").length})`);
  const d = runMode(sd, "adaboost-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage AdaboostRefusal") &&
    dlines.includes("direct-secret AdaboostRefusal") &&
    dlines.includes("direct-bad-rounds AdaboostRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean clf:status:status:key=examples:value=1:items=p1:1:0:0:total=1:count=0:changed=0") &&
    trapEvents(sd, "adaboost-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "adaboost-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "adaboost-c1").length >= 7 &&
      queueStatus(sd, "adaboost-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "adaboost-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "adaboost-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "adaboost-c1");
  const ev = trapEvents(sd, "adaboost-c1");
  check(drv2.rc === 0 && queueStatus(sd, "adaboost-c1") === "done" &&
    String(r.value).includes('kill:yes:clf:classify:classified:key=label=1:value=1:items=label=1,score=0.549307:total=6:count=2:changed=1') &&
    ev.length === 8,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "adaboost-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "adaboost-d1") === "done" &&
    String(r.result?.value).includes('mock:clf:add-example:example-added:key=p1:value=1'),
    `D OK: mock leg — host-owned adaboost identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
