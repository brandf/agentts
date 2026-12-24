#!/usr/bin/env bun
/**
 * support-vector trap (PM sequence 2026-12-23v slice 2).
 *   A. Basic: exact sequence;
 *      journal + timeline + support-vector list.
 *   B. Hostile: bad-op, duplicate-id, classify-before-train, non-separable, bad-epochs, epochs-on-classify, secret-name, secret-field, unknown-field
 *      refused named SupportVectorRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned support-vector same.
 *   SUPPORT_VECTOR_WORKDIR=<dir> bun tests/test-support-vector.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-support-vector.ts");
const WORKDIR = process.env.SUPPORT_VECTOR_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "support-vector-"));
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
  return journalEvents(sd, runId).filter((e) => ["support-vector-example-added", "support-vector-trained", "support-vector-classified", "support-vector-status"].includes(e.event));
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
  const r = runMode(sd, "support-vector-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "support-vector-a1") === "done" &&
    lines.includes("clf:add-example:example-added:key=p1:value=1:items=p1:1:2:0:total=1:count=0:changed=1") &&
    lines.includes("clf:train:trained:key=margin=1.381391:value=1.381391:items=w0=0.575,w1=0.025,b=0.35495,margin=1.381391,epochs=10:total=4:count=1:changed=1:examples=p1:1:2:0;p2:1:3:1;n1:-1:-2:0;n2:-1:-3:-1:models=w0=0.575,w1=0.025,b=0.35495,margin=1.381391,epochs=10") &&
    lines.includes("clf:classify:classified:key=label=1:value=1:items=label=1,score=1.50495:total=4:count=2:changed=1") &&
    lines.includes("clf:classify:classified:key=label=-1:value=-1:items=label=-1,score=-0.79505:total=4:count=3:changed=1") &&
    lines.includes("clf:status:status:key=examples:value=4:items=p1:1:2:0,p2:1:3:1,n1:-1:-2:0,n2:-1:-3:-1:total=4:count=3:changed=0"),
    `A OK: basic exact (${lines.slice(0, 1600)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "support-vector-a1");
  check(ev.length === 8,
    `A OK: support-vector events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "support-vector-a1", "--state-dir", sd]);
  check(tl.out.includes('support-vector "clf" example-added key=p1 total=1 count=0'),
    `A OK: timeline names the support-vector in plain words`);
  const list = cli(["support-vector", "list", "support-vector-a1", "--name", "clf", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed["support-vector"].length === 8 &&
    parsed["support-vector"].every((e: any) => e.name === "clf"),
    `A OK: support-vector list --name --json queries records`);
  const plain = cli(["support-vector", "list", "support-vector-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('support-vector "clf" add-example example-added key=p1 total=1 count=0 changed=1'),
    `A OK: support-vector list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "support-vector-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op SupportVectorRefusal") &&
    lines.includes("duplicate-id SupportVectorRefusal") &&
    lines.includes("classify-before-train SupportVectorRefusal") &&
    lines.includes("non-separable SupportVectorRefusal") &&
    lines.includes("bad-epochs SupportVectorRefusal") &&
    lines.includes("epochs-on-classify SupportVectorRefusal") &&
    lines.includes("secret-name SupportVectorRefusal") &&
    lines.includes("secret-field SupportVectorRefusal") &&
    lines.includes("unknown-field SupportVectorRefusal") &&
    lines.includes("duplicate id") &&
    lines.includes("classify before train") &&
    lines.includes("non-separable examples") &&
    lines.includes("secret-named") &&
    lines.includes("clean clf:train:trained:key=margin="),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "support-vector-b1").length === 5,
    `B OK: only the clean records journaled (${trapEvents(sd, "support-vector-b1").length})`);
  const d = runMode(sd, "support-vector-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage SupportVectorRefusal") &&
    dlines.includes("direct-secret SupportVectorRefusal") &&
    dlines.includes("direct-bad-epochs SupportVectorRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean clf:status:status:key=examples:value=1:items=p1:1:2:0:total=1:count=0:changed=0") &&
    trapEvents(sd, "support-vector-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "support-vector-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "support-vector-c1").length >= 5 &&
      queueStatus(sd, "support-vector-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "support-vector-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "support-vector-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "support-vector-c1");
  const ev = trapEvents(sd, "support-vector-c1");
  check(drv2.rc === 0 && queueStatus(sd, "support-vector-c1") === "done" &&
    String(r.value).includes('kill:yes:clf:classify:classified:key=label=1:value=1:items=label=1,score=1.50495:total=4:count=2:changed=1') &&
    ev.length === 6,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "support-vector-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "support-vector-d1") === "done" &&
    String(r.result?.value).includes('mock:clf:add-example:example-added:key=p1:value=1'),
    `D OK: mock leg — host-owned support-vector identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
