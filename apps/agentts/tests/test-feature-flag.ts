#!/usr/bin/env bun
/**
 * Feature-flag trap (PM sequence 2026-12-23h slice 6).
 *   A. Basic: define/check exact at 0/100 percent,
 *      deterministic bucket stable across checks and
 *      exact at the bucket boundary, status; journal
 *      + timeline + feature-flag list query.
 *   B. Hostile: bad flag/op, define without percent,
 *      percent out of range, define drift, unknown
 *      flag check, fields on wrong op, secret
 *      name/flag/subject/field, unknown field refused
 *      named FeatureFlagRefusal, only clean flags
 *      journaled; direct-trap garbage same.
 *   C. Cross-shift: define, park at a gate; driver
 *      SIGKILLed; gate answered while dead; restart
 *      replays the define exactly once, checks on.
 *   D. Mock leg: host-owned feature-flag identical.
 *   FEATURE_FLAG_WORKDIR=<dir> bun tests/test-feature-flag.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-feature-flag.ts");
const WORKDIR = process.env.FEATURE_FLAG_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "feature-flag-"));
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
function featureFlagEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => ["feature-flag-defined", "feature-flag-checked", "feature-flag-status"].includes(e.event));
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
  const r = runMode(sd, "feature-flag-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "feature-flag-a1") === "done" &&
    lines.includes("flags:define:beta:null:defined:percent=100:bucket=null:enabled=null") &&
    lines.includes("flags:check:beta:alice:enabled:percent=100:bucket=") &&
    lines.includes("flags:define:off:null:defined:percent=0:bucket=null:enabled=null") &&
    lines.includes("flags:check:off:alice:disabled:percent=0:bucket=") &&
    lines.includes("bucket-stable=true") &&
    lines.includes("flags:check:edge:alice:disabled:") &&
    lines.includes("flags:check:edge2:alice:enabled:") &&
    lines.includes("flags:status:null:null:status:percent=null:bucket=null:enabled=null:flags=[beta=100,off=0,probe=50,edge="),
    `A OK: bucket deterministic, boundary exact (${lines.slice(0, 1400)} ${r.err.slice(0, 200)})`);
  const ev = featureFlagEvents(sd, "feature-flag-a1");
  check(ev.length === 12 && ev[1].enabled === true && ev[3].enabled === false &&
    ev[5].bucket === ev[6].bucket,
    `A OK: feature-flag-defined/-checked/-status journaled (${ev.length} events)`);
  const tl = cli(["timeline", "feature-flag-a1", "--state-dir", sd]);
  check(tl.out.includes('feature-flag "flags" defined beta - enabled=null') &&
    tl.out.includes('feature-flag "flags" checked beta alice enabled=true'),
    `A OK: timeline names the feature-flag in plain words`);
  const list = cli(["feature-flag", "list", "feature-flag-a1", "--name", "flags", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.featureFlag.length === 12 &&
    parsed.featureFlag.every((e: any) => e.name === "flags"),
    `A OK: feature-flag list --name --json queries the flags`);
  const plain = cli(["feature-flag", "list", "feature-flag-a1", "--state-dir", sd]);
  check(plain.rc === 0 && plain.out.includes('feature-flag "flags" check beta enabled bucket='),
    `A OK: feature-flag list names flags in plain words`);
}

// ---------------------------------------------------------------- B. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "feature-flag-b1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-flag FeatureFlagRefusal") &&
    lines.includes("bad-op FeatureFlagRefusal") &&
    lines.includes("define-no-percent FeatureFlagRefusal") &&
    lines.includes("percent-oversized FeatureFlagRefusal") &&
    lines.includes("percent-negative FeatureFlagRefusal") &&
    lines.includes("define-drift FeatureFlagRefusal") && lines.includes("drifts") &&
    lines.includes("check-unknown FeatureFlagRefusal") && lines.includes("unknown flag") &&
    lines.includes("check-no-subject FeatureFlagRefusal") &&
    lines.includes("subject-on-define FeatureFlagRefusal") &&
    lines.includes("percent-on-check FeatureFlagRefusal") &&
    lines.includes("secret-flag FeatureFlagRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-subject FeatureFlagRefusal") &&
    lines.includes("secret-name FeatureFlagRefusal") &&
    lines.includes("secret-field FeatureFlagRefusal") &&
    lines.includes("unknown-field FeatureFlagRefusal") &&
    lines.includes("clean flags:check:beta:alice:"),
    `B OK: hostile specs refused named, clean check intact (${lines.slice(0, 2000)})`);
  check(featureFlagEvents(sd, "feature-flag-b1").length === 2,
    `B OK: only the clean flags journaled (${featureFlagEvents(sd, "feature-flag-b1").length})`);
  const d = runMode(sd, "feature-flag-b2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FeatureFlagRefusal") &&
    dlines.includes("direct-secret FeatureFlagRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-check-unknown FeatureFlagRefusal") &&
    dlines.includes("clean flags:check:beta:alice:enabled:percent=100:bucket=") &&
    featureFlagEvents(sd, "feature-flag-b2").length === 2,
    `B OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- C. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "feature-flag-c1", "kill").rc === 0, `C OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => featureFlagEvents(sd, "feature-flag-c1").length >= 1 &&
      queueStatus(sd, "feature-flag-c1") === "held",
    60_000, "defined, run held at gate");
  check(saw, `C OK: defined before kill, run held at gate`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  const ans = cli(["deliver-gate", "feature-flag-c1", '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `C OK: gate answered while driver dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  if (queueStatus(sd, "feature-flag-c1") !== "done") drv2 = drive(sd);
  const r = result(sd, "feature-flag-c1");
  const ev = featureFlagEvents(sd, "feature-flag-c1");
  check(drv2.rc === 0 && queueStatus(sd, "feature-flag-c1") === "done" &&
    String(r.value).includes("kill:yes:flags:check:off:alice:disabled:percent=0:bucket=") &&
    ev.length === 4 && ev[3].enabled === false,
    `C OK: SIGKILL cross-shift replay define exactly once, checks on after gate (rc=${drv2.rc} value=${r.value} events=${ev.length} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- D. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "feature-flag-d1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "feature-flag-d1") === "done" &&
    String(r.result?.value).includes(
      "mock:flags:check:beta:alice:enabled:percent=100:bucket="),
    `D OK: mock leg — host-owned feature-flag identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
