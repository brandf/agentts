#!/usr/bin/env bun
/**
 * Calibration trap (PM sequence 2026-12-23j slice 7).
 *   A. Basic: record x4, status;
 *      journal + timeline + calibration list.
 *   B. Hostile: bad op, probability out of range, non-boolean outcome, probability on status, secret name/field, unknown field
 *      refused named CalibrationRefusal, only clean
 *      records journaled; direct-trap garbage same.
 *   C. Cross-shift: act, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays exactly once, then on.
 *   D. Mock leg: host-owned calibration same.
 *   CALIBRATION_WORKDIR=<dir> bun tests/test-calibration.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-calibration.ts");
const WORKDIR = process.env.CALIBRATION_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "calibration-"));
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
  return journalEvents(sd, runId).filter((e) => ["calibration-recorded", "calibration-status"].includes(e.event));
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
  const r = runMode(sd, "calibration-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "calibration-a1") === "done" &&
    lines.includes("model:record:recorded:records=1:brier=0.0100:accuracy=1.00:meanProbability=0.90:baseRate=1.00") &&
    lines.includes("model:record:recorded:records=2:brier=0.0250:accuracy=1.00:meanProbability=0.85:baseRate=1.00") &&
    lines.includes("model:record:recorded:records=3:brier=0.0300:accuracy=1.00:meanProbability=0.63:baseRate=0.67") &&
    lines.includes("model:record:recorded:records=4:brier=0.1125:accuracy=0.75:meanProbability=0.63:baseRate=0.50") &&
    lines.includes("model:status:status:records=4:brier=0.1125:accuracy=0.75:meanProbability=0.63:baseRate=0.50"),
    `A OK: basic exact (${lines.slice(0, 1100)} ${r.err.slice(0, 200)})`);
  const ev = trapEvents(sd, "calibration-a1");
  check(ev.length === 5,
    `A OK: calibration events journaled (${ev.length} events)`);
  const tl = cli(["timeline", "calibration-a1", "--state-dir", sd]);
  check(tl.out.includes('calibration "model" recorded records=1 brier=0.009999999999999995'),
    `A OK: timeline names the calibration in plain words`);
  const list = cli(["calibration", "list", "calibration-a1", "--name", 'model', "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.calibration.length === 5 &&
    parsed.calibration.every((e: any) => e.name === 'model'),
    `A OK: calibration list --name --json queries records`);
  const plain = cli(["calibration", "list", "calibration-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('calibration "model" record recorded records=1 brier=0.009999999999999995 accuracy=1'),
    `A OK: calibration list names records in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "calibration-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op CalibrationRefusal") &&
    lines.includes("prob-too-high CalibrationRefusal") &&
    lines.includes("prob-negative CalibrationRefusal") &&
    lines.includes("outcome-nonbool CalibrationRefusal") &&
    lines.includes("probability-on-status CalibrationRefusal") &&
    lines.includes("secret-name CalibrationRefusal") &&
    lines.includes("secret-field CalibrationRefusal") &&
    lines.includes("unknown-field CalibrationRefusal") &&
    lines.includes("secret-named") &&
    lines.includes("clean model:record:recorded:records=2:brier=0.0250:accuracy=1.00:meanProbability=0.55:baseRate=0.50"),
    `B OK: hostile specs refused named, clean intact (${lines.slice(0, 2400)})`);
  check(trapEvents(sd, "calibration-b1").length === 2,
    `B OK: only the clean records journaled (${trapEvents(sd, "calibration-b1").length})`);
  const d = runMode(sd, "calibration-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage CalibrationRefusal") &&
    dlines.includes("direct-secret CalibrationRefusal") &&
    dlines.includes("direct-prob-garbage CalibrationRefusal") &&
    dlines.includes("secret-named") &&
    dlines.includes("clean model:status:status:records=1:brier=0.0100:accuracy=1.00:meanProbability=0.90:baseRate=1.00") &&
    trapEvents(sd, "calibration-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals (${dlines.slice(0, 1200)})`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "calibration-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => trapEvents(sd, "calibration-c1").length >= 1 &&
      queueStatus(sd, "calibration-c1") === "held",
    60_000, "acted, run held at gate");
  check(saw, `C OK: acted before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "calibration-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "calibration-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "calibration-c1");
  const ev = trapEvents(sd, "calibration-c1");
  check(drv2.rc === 0 && queueStatus(sd, "calibration-c1") === "done" &&
    String(r.value).includes('kill:yes:model:status:status:records=2:brier=0.0250:accuracy=1.00:meanProbability=0.55:baseRate=0.50') &&
    ev.length === 3,
    `C OK: SIGKILL cross-shift replay exactly once, then on (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "calibration-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "calibration-d1") === "done" &&
    String(r.result?.value).includes('mock:model:record:recorded:records=1:brier=0.0100:accuracy=1.00:meanProbability=0.90:baseRate=1.00'),
    `D OK: mock leg — host-owned calibration identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
