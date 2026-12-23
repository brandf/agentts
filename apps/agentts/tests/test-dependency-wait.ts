#!/usr/bin/env bun
/**
 * Dependency-wait trap (PM sequence 2026-12-23e slice 6).
 *   A. Cross-run basic: producer run settles done and
 *      publishes dep-report v2 in its own drive; a later
 *      waiter run is satisfied by the named run state +
 *      artifact version; journal + timeline +
 *      dependency-wait list.
 *   B. Failed + timeout: waiting done on a failed run
 *      returns failed named at once; missing run +
 *      artifact bound expires named timeout, polls
 *      bounded (pollMs sleep, no busy-spin).
 *   C. Hostile: empty/oversized/duplicate dependencies,
 *      self-dependency, bad kind/runId/state/artifact,
 *      version zero/fraction, timeout/poll out of range,
 *      secret name+field+dep-field+artifact, unknown
 *      field refused named DependencyWaitRefusal, only
 *      clean wait journaled; direct-trap garbage same.
 *   D. Cross-shift: producer parks at a gate (artifact
 *      v2 published, run held); waiter SIGKILLed
 *      mid-wait after dependency-wait-started; gate
 *      answered while dead; restart drives producer
 *      done first (queue order), resumes journaled
 *      deadline, satisfied cross-run, terminal once.
 *   E. Mock leg: host-owned dependency-wait identical.
 *   DEPENDENCY_WAIT_WORKDIR=<dir> bun tests/test-dependency-wait.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-dependency-wait.ts");
const WORKDIR = process.env.DEPENDENCY_WAIT_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "dependency-wait-"));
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
  ids: { producerRunId: string; failedRunId: string },
  opts: { adapter?: string } = {}) {
  return cli(["run", WORKFLOW, "--run-id", runId, "--adapter", opts.adapter ?? "direct",
    "--gates", "hold",
    "--input", JSON.stringify({ mode, label: runId, ...ids }),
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
function waitEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("dependency-wait-"));
}
async function waitFor(cond: () => boolean, timeoutMs: number, what: string): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (cond()) return true; await sleep(50); }
  check(false, `timeout waiting for: ${what}`); return false;
}
function runMode(sd: string, runId: string, mode: string,
  ids: { producerRunId: string; failedRunId: string },
  opts: { adapter?: string } = {}) {
  const s = submit(sd, runId, mode, ids, opts);
  const d = drive(sd, opts);
  return { result: result(sd, runId), err: `${s.err} ${d.err}`.trim() };
}
/** Producer settles done + dep-report v2, in its own drive. */
function produce(sd: string, producerRunId: string, opts: { adapter?: string } = {}) {
  return runMode(sd, producerRunId, "produce",
    { producerRunId, failedRunId: "unused-failed" }, opts);
}

// ---------------------------------------------------------------- A. basic cross-run
{
  const sd = stateDirFor("basic");
  const ids = { producerRunId: "dep-producer-a", failedRunId: "dep-failed-a" };
  const p = produce(sd, ids.producerRunId);
  check(queueStatus(sd, ids.producerRunId) === "done" &&
    p.result?.value === "produce:v1,v2",
    `A OK: producer run done, dep-report v1+v2 published (${p.result?.value} ${p.err.slice(0, 200)})`);
  const r = runMode(sd, "dependency-wait-a1", "basic", ids);
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "dependency-wait-a1") === "done" &&
    lines.includes(`basic:satisfied:satisfied=true:failed=false:timedOut=false`) &&
    lines.includes(`run:${ids.producerRunId}:done:is=done:sat=true:fail=false:v=null`) &&
    lines.includes(`artifact:dep-report:version>=2:is=present:sat=true:fail=false:v=2`),
    `A OK: cross-run wait satisfied by named run done + artifact v2 (${r.result?.value} ${lines.slice(0, 400)} ${r.err.slice(0, 200)})`);
  const ev = waitEvents(sd, "dependency-wait-a1");
  check(ev.filter((e) => e.event === "dependency-wait-started").length === 1 &&
    ev.filter((e) => e.event === "dependency-wait-satisfied").length === 1 &&
    ev.some((e) => e.event === "dependency-wait-started" &&
      Array.isArray(e.dependencies) && e.dependencies.length === 2),
    `A OK: start + satisfied journaled with dependencies (${ev.map((e) => e.event).join(",")})`);
  const tl = cli(["timeline", "dependency-wait-a1", "--state-dir", sd]);
  check(tl.out.includes('dependency wait "basic" satisfied:') &&
    tl.out.includes(`run "${ids.producerRunId}" (done) is done`) &&
    tl.out.includes('artifact "dep-report" (version>=2) is present'),
    `A OK: timeline names the wait in plain words`);
  const list = cli(["dependency-wait", "list", "dependency-wait-a1", "--name", "basic", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.waits.length === 2 &&
    parsed.waits.every((v: any) => v.name === "basic") &&
    parsed.waits.some((v: any) => v.status === "satisfied" && v.reason === "satisfied"),
    `A OK: dependency-wait list --name --json queries the waits`);
}

// ---------------------------------------------------------------- B. failed + timeout
{
  const sd = stateDirFor("failed");
  const ids = { producerRunId: "dep-producer-b", failedRunId: "dep-failed-b" };
  submit(sd, ids.failedRunId, "fail", ids);
  drive(sd);
  check(queueStatus(sd, ids.failedRunId) === "failed",
    `B OK: failed producer settled failed`);
  const t0 = Date.now();
  const r = runMode(sd, "dependency-wait-b1", "failed", ids);
  const wall = Date.now() - t0;
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "dependency-wait-b1") === "done" &&
    lines.includes(`doomed:failed:satisfied=false:failed=true:timedOut=false`) &&
    lines.includes(`run:${ids.failedRunId}:done:is=failed:sat=false:fail=true`) &&
    waitEvents(sd, "dependency-wait-b1")
      .filter((e) => e.event === "dependency-wait-failed" && e.reason === "failed").length === 1,
    `B OK: terminal-wrong run returns failed named at once (wall=${wall} value=${r.result?.value})`);
  const tl = cli(["timeline", "dependency-wait-b1", "--state-dir", sd]);
  check(tl.out.includes('dependency wait "doomed" failed:'),
    `B OK: timeline names the failure in plain words`);
}
{
  const sd = stateDirFor("timeout");
  const ids = { producerRunId: "dep-producer-b2", failedRunId: "dep-failed-b2" };
  const r = runMode(sd, "dependency-wait-b2", "timeout", ids);
  const lines = (r.result?.lines ?? []).join("\n");
  const m = lines.match(/still:timeout:satisfied=false:failed=false:timedOut=true:polls=(\d+):waited=(\d+)/);
  check(queueStatus(sd, "dependency-wait-b2") === "done" && !!m &&
    Number(m[1]) >= 2 && Number(m[1]) <= 8 && Number(m[2]) >= 400 &&
    lines.includes("run:never-submitted-run:done:is=missing") &&
    lines.includes("artifact:never-published:version>=3:is=missing") &&
    waitEvents(sd, "dependency-wait-b2")
      .filter((e) => e.event === "dependency-wait-timeout" && e.reason === "timeout").length === 1,
    `B OK: timeout named on missing run+artifact, polls bounded no busy-spin (polls=${m?.[1]} waited=${m?.[2]} value=${r.result?.value})`);
  const list = cli(["dependency-wait", "list", "dependency-wait-b2", "--state-dir", sd]);
  check(list.rc === 0 && list.out.includes('dependency wait "still" timed out after 400ms'),
    `B OK: dependency-wait list names the timeout`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const ids = { producerRunId: "dep-producer-c", failedRunId: "dep-failed-c" };
  produce(sd, ids.producerRunId);
  const r = runMode(sd, "dependency-wait-c1", "hostile", ids);
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("deps-empty DependencyWaitRefusal") &&
    lines.includes("deps-oversized DependencyWaitRefusal") &&
    lines.includes("deps-duplicate DependencyWaitRefusal") && lines.includes("twice") &&
    lines.includes("self-dependency DependencyWaitRefusal") && lines.includes("its own run") &&
    lines.includes("bad-kind DependencyWaitRefusal") &&
    lines.includes("bad-run-id DependencyWaitRefusal") &&
    lines.includes("bad-state DependencyWaitRefusal") &&
    lines.includes("bad-artifact DependencyWaitRefusal") &&
    lines.includes("version-zero DependencyWaitRefusal") &&
    lines.includes("version-fraction DependencyWaitRefusal") &&
    lines.includes("timeout-neg DependencyWaitRefusal") &&
    lines.includes("timeout-over DependencyWaitRefusal") &&
    lines.includes("poll-zero DependencyWaitRefusal") && lines.includes("never busy-spins") &&
    lines.includes("poll-over DependencyWaitRefusal") &&
    lines.includes("secret-name DependencyWaitRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field DependencyWaitRefusal") &&
    lines.includes("secret-dep-field DependencyWaitRefusal") &&
    lines.includes("secret-artifact DependencyWaitRefusal") &&
    lines.includes("unknown-field DependencyWaitRefusal") &&
    lines.includes("clean hostile:satisfied:satisfied=true"),
    `C OK: hostile specs refused named, clean wait intact (${lines.slice(0, 1600)})`);
  check(waitEvents(sd, "dependency-wait-c1")
      .filter((e) => e.event === "dependency-wait-started").length === 1 &&
    waitEvents(sd, "dependency-wait-c1")
      .filter((e) => e.event === "dependency-wait-satisfied").length === 1,
    `C OK: only the clean wait journaled`);
  const d = runMode(sd, "dependency-wait-c2", "direct-hostile", ids);
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage DependencyWaitRefusal") &&
    dlines.includes("direct-secret DependencyWaitRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-timeout DependencyWaitRefusal") &&
    dlines.includes("direct-self DependencyWaitRefusal") &&
    dlines.includes("clean direct:satisfied:satisfied=true"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  const ids = { producerRunId: "dep-producer-d", failedRunId: "dep-failed-d" };
  // Producer first in queue order: it publishes
  // dep-report v2 then parks at a gate (held), so the
  // waiter behind it waits on producer-done; on the
  // restart drive the producer completes before the
  // stranded waiter resumes.
  check(submit(sd, ids.producerRunId, "produce-gated", ids).rc === 0 &&
    submit(sd, "dependency-wait-d1", "kill", ids).rc === 0,
    `D OK: gate-held producer + kill waiter submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => waitEvents(sd, "dependency-wait-d1").some((e) => e.event === "dependency-wait-started"),
    60_000, "dependency-wait-started journaled, wait running");
  check(saw, `D OK: wait started (deadline journaled) before kill`);
  await sleep(300);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  check(queueStatus(sd, ids.producerRunId) === "held",
    `D OK: producer held at gate while waiter dead`);
  const ans = cli(["deliver-gate", ids.producerRunId, '{"answer":"yes"}', "--state-dir", sd]);
  check(ans.rc === 0, `D OK: gate answered while waiter dead (${ans.out.trim()} ${ans.err.slice(0, 120)})`);
  let drv2 = drive(sd);
  check(queueStatus(sd, ids.producerRunId) === "done" &&
    result(sd, ids.producerRunId)?.value === "produce-gated:v1,v2:yes",
    `D OK: producer completed cross-run on restart drive`);
  if (queueStatus(sd, "dependency-wait-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "dependency-wait-d1");
  const ev = waitEvents(sd, "dependency-wait-d1");
  check(drv2.rc === 0 && queueStatus(sd, "dependency-wait-d1") === "done" &&
    String(r.value).includes(`kill:kill:satisfied:satisfied=true:failed=false:timedOut=false`) &&
    String(r.value).includes(`run:${ids.producerRunId}:done:is=done:sat=true`) &&
    String(r.value).includes(`artifact:dep-report:version>=2:is=present:sat=true:fail=false:v=2`) &&
    ev.filter((e) => e.event === "dependency-wait-started").length === 1 &&
    ev.filter((e) => e.event === "dependency-wait-satisfied").length === 1 &&
    ev.filter((e) => e.event === "dependency-wait-timeout").length === 0,
    `D OK: SIGKILL mid-wait restart resumes deadline, cross-run satisfaction after gate answer seen, terminal once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const ids = { producerRunId: "dep-producer-e", failedRunId: "dep-failed-e" };
  produce(sd, ids.producerRunId, { adapter: "mock" });
  const r = runMode(sd, "dependency-wait-e1", "mock", ids, { adapter: "mock" });
  check(queueStatus(sd, "dependency-wait-e1") === "done" &&
    String(r.result?.value).includes("mock:basic:satisfied:satisfied=true") &&
    String(r.result?.value).includes(`run:${ids.producerRunId}:done:is=done:sat=true`) &&
    String(r.result?.value).includes("artifact:dep-report:version>=2:is=present:sat=true"),
    `E OK: mock leg — host-owned dependency-wait identical (${r.result?.value} ${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
