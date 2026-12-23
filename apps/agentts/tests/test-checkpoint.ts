#!/usr/bin/env bun
/**
 * Checkpoint trap (PM sequence 2026-12-23d slice 4).
 *   A. Basic: save + restore exact state + fork + restore
 *      fork with provenance, journal checkpoint-saved/
 *      -restored/-forked hash only (state absent),
 *      timeline plain words; cross-run restore exact.
 *   B. Namespace: checkpoint invisible cross-namespace
 *      (restore refused named unknown, list empty); list
 *      --json in owning namespace names both checkpoints.
 *   C. Hostile: bad op/name, secret name, no state,
 *      secret key in state, op-mismatched fields, unknown
 *      restore/fork, duplicate name/fork, secret+unknown
 *      field refused named CheckpointRefusal, only the
 *      clean checkpoint stored; direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      save; restart restores exact state, saved exactly
 *      once, events journaled once.
 *   E. Mock leg: host-owned save+restore identical.
 *   CHECKPOINT_WORKDIR=<dir> bun tests/test-checkpoint.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-checkpoint.ts");
const WORKDIR = process.env.CHECKPOINT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "checkpoint-"));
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
function submit(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold", "--input", JSON.stringify({ mode, label: runId }),
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function drive(sd: string, opts: { adapter?: string; namespace?: string } = {}) {
  return cli(["queue", "run", "--adapter", opts.adapter ?? "direct", "--gates", "hold",
    ...(opts.namespace ? ["--namespace", opts.namespace] : []), "--state-dir", sd]);
}
function result(sd: string, runId: string, namespace?: string): any {
  const r = cli(["result", runId, ...(namespace ? ["--namespace", namespace] : []), "--state-dir", sd]);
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
function checkpointEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("checkpoint-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string, opts: { adapter?: string; namespace?: string } = {}) {
  const s = submit(sd, runId, mode, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId, opts.namespace), err: `${s.err} ${d.err}`.trim() };
}



const STATE_JSON = JSON.stringify({
  step: 3, plan: ["research", "build"],
  flags: { done: true, retries: 2 }, note: "exact-state-marker",
});

// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "ckpt-a1", "basic");
  check(queueStatus(sd, "ckpt-a1") === "done" &&
    String(r.result?.value).includes(`restore:basic-ckpt:state=${STATE_JSON}:from=ckpt-a1:forkedFrom=null`) &&
    String(r.result?.value).includes(`fork:basic-fork:state=${STATE_JSON}:from=ckpt-a1:forkedFrom=basic-ckpt`) &&
    String(r.result?.value).includes(`restore:basic-fork:state=${STATE_JSON}`),
    `A OK: save/restore exact + fork provenance (${r.result?.value} ${r.err.slice(0, 200)})`);
  const ev = checkpointEvents(sd, "ckpt-a1");
  check(ev.filter((e) => e.event === "checkpoint-saved").length === 1 &&
    ev.filter((e) => e.event === "checkpoint-restored").length === 2 &&
    ev.filter((e) => e.event === "checkpoint-forked").length === 1 &&
    typeof ev[0].stateHash === "string" &&
    !JSON.stringify(ev).includes("exact-state-marker"),
    `A OK: checkpoint events journaled hash + provenance, state absent`);
  const tl = cli(["timeline", "ckpt-a1", "--state-dir", sd]);
  check(tl.out.includes('checkpoint "basic-ckpt" saved') &&
    tl.out.includes('checkpoint "basic-fork" forked from "basic-ckpt"'),
    `A OK: timeline names save + fork in plain words`);
  const cross = runMode(sd, "ckpt-a2", "restore");
  check(String(cross.result?.value).includes(`restore:basic-ckpt:state=${STATE_JSON}:from=ckpt-a1`),
    `A OK: cross-run restore exact with provenance (${cross.result?.value})`);
}

// ---------------------------------------------------------------- B. namespace
{
  const sd = stateDirFor("ns");
  runMode(sd, "ckpt-b1", "basic");
  cli(["namespace", "add", "proj-a", "--state-dir", sd]);
  const cross = runMode(sd, "ckpt-b2", "restore", { namespace: "proj-a" });
  check(queueStatus(sd, "ckpt-b2") !== "done" || String(cross.result?.value ?? "").includes("CheckpointRefusal") ||
    JSON.stringify(cross.result).includes("names no checkpoint"),
    `B OK: no cross-namespace restore (${JSON.stringify(cross.result).slice(0, 200)})`);
  const crossList = cli(["checkpoint", "list", "--json", "--namespace", "proj-a", "--state-dir", sd]);
  check(JSON.parse(crossList.out).checkpoints.length === 0,
    `B OK: checkpoint list empty in proj-a`);
  const list = cli(["checkpoint", "list", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.checkpoints.length === 2 &&
    parsed.checkpoints[0].name === "basic-ckpt" &&
    parsed.checkpoints[1].forkedFrom === "basic-ckpt",
    `B OK: checkpoint list names both with provenance`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "ckpt-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-op CheckpointRefusal") &&
    lines.includes("bad-name CheckpointRefusal") &&
    lines.includes("secret-name CheckpointRefusal") && lines.includes("secret-named") &&
    lines.includes("no-state CheckpointRefusal") &&
    lines.includes("secret-in-state CheckpointRefusal") &&
    lines.includes("save-with-as CheckpointRefusal") &&
    lines.includes("restore-unknown CheckpointRefusal") && lines.includes("names no checkpoint") &&
    lines.includes("restore-with-state CheckpointRefusal") &&
    lines.includes("secret-field CheckpointRefusal") &&
    lines.includes("unknown-field CheckpointRefusal") &&
    lines.includes("duplicate-name CheckpointRefusal") && lines.includes("unique") &&
    lines.includes("fork-unknown CheckpointRefusal") &&
    lines.includes("fork-duplicate CheckpointRefusal") &&
    lines.includes(`clean restore:hostile-ckpt:state=${STATE_JSON}`),
    `C OK: hostile specs refused named, clean checkpoint intact (${lines.slice(0, 700)})`);
  const list = cli(["checkpoint", "list", "--json", "--state-dir", sd]);
  check(JSON.parse(list.out).checkpoints.length === 1,
    `C OK: only the clean checkpoint stored`);
  const d = runMode(sd, "ckpt-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage CheckpointRefusal") &&
    dlines.includes("direct-secret CheckpointRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-op CheckpointRefusal") &&
    dlines.includes("clean save:direct-ckpt"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "ckpt-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => checkpointEvents(sd, "ckpt-d1").some((e) => e.event === "checkpoint-saved"),
    60_000, "checkpoint saved, slow exec running");
  check(saw, `D OK: checkpoint saved + journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "ckpt-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "ckpt-d1");
  const ev = checkpointEvents(sd, "ckpt-d1");
  check(drv2.rc === 0 && queueStatus(sd, "ckpt-d1") === "done" &&
    String(r.value).startsWith(`kill:slow-done:restore:kill-ckpt:state=${STATE_JSON}:from=ckpt-d1`) &&
    ev.filter((e) => e.event === "checkpoint-saved").length === 1 &&
    ev.filter((e) => e.event === "checkpoint-restored").length === 1,
    `D OK: SIGKILL restart restores exact state exactly once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "ckpt-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "ckpt-e1") === "done" &&
    String(r.result?.value).includes(`restore:mock-ckpt:state=${STATE_JSON}`),
    `E OK: mock leg — host-owned save+restore identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
