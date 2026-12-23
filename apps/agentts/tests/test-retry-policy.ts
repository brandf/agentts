#!/usr/bin/env bun
/**
 * Retry-policy trap (PM sequence 2026-12-23d slice 7).
 *   A. Basic: flaky loop fail/fail/succeed under declared
 *      backoff+jitter, every attempt journaled
 *      retry-attempt with delay in declared bounds,
 *      timeline plain words, retry list queries attempts.
 *   B. Bounded named: max-attempts exhaustion and
 *      delay-budget exhaustion, journaled retry-exhausted
 *      with reason.
 *   C. Hostile: bad maxAttempts / attempt beyond max /
 *      bad outcome/backoff / secret name+field / unknown
 *      field / policy drift / attempt skip refused named
 *      RetryRefusal, only clean attempts journaled;
 *      direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      first failed attempt; restart continues sequence
 *      exactly once, attempts journaled once.
 *   E. Mock leg: host-owned retry loop identical.
 *   RETRY_POLICY_WORKDIR=<dir> bun tests/test-retry-policy.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-retry-policy.ts");
const WORKDIR = process.env.RETRY_POLICY_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "retry-policy-"));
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
function retryEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("retry-"));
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



// ---------------------------------------------------------------- A. basic
{
  const sd = stateDirFor("basic");
  const r = runMode(sd, "retry-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "retry-a1") === "done" &&
    String(r.result?.value).includes("flaky:attempt3/3:retry=false:delay=0:left=0:exhausted=false:succeeded") &&
    lines.includes("flaky:attempt1/3:retry=true") &&
    lines.includes("flaky:attempt2/3:retry=true"),
    `A OK: flaky loop fail/fail/succeed (${r.result?.value} ${r.err.slice(0, 200)})`);
  const ev = retryEvents(sd, "retry-a1").filter((e) => e.event === "retry-attempt");
  check(ev.length === 3 &&
    ev[0].delayMs >= 10 && ev[0].delayMs <= 15 &&
    ev[1].delayMs >= 20 && ev[1].delayMs <= 25 &&
    ev[2].outcome === "succeeded" && ev[2].delayMs === 0 &&
    ev[0].error === "boom-1",
    `A OK: attempts journaled with backoff+jitter delays in declared bounds (${ev.map((e) => e.delayMs).join(",")})`);
  const tl = cli(["timeline", "retry-a1", "--state-dir", sd]);
  check(tl.out.includes('retry "flaky" attempt 1/3 failed — retrying after') &&
    tl.out.includes('retry "flaky" attempt 3/3 succeeded'),
    `A OK: timeline names retry attempts in plain words`);
  const list = cli(["retry", "list", "retry-a1", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.retries.length === 3 &&
    parsed.retries[2].reason === "succeeded",
    `A OK: retry list --json queries the attempts`);
}

// ---------------------------------------------------------------- B. bounded named
{
  const sd = stateDirFor("bounded");
  const e = runMode(sd, "retry-b1", "exhausted");
  check(String(e.result?.value).includes("always-down:attempt2/2:retry=false:delay=0:left=0:exhausted=true:max-attempts") &&
    retryEvents(sd, "retry-b1").some((x) => x.event === "retry-exhausted" && x.reason === "max-attempts"),
    `B OK: max-attempts exhaustion named + journaled (${e.result?.value})`);
  const d = runMode(sd, "retry-b2", "delay-budget");
  check(String(d.result?.value).includes("budgeted:attempt1/5:retry=true:delay=100") &&
    String(d.result?.value).includes("budgeted:attempt2/5:retry=false:delay=0:left=3:exhausted=true:delay-budget") &&
    retryEvents(sd, "retry-b2").some((x) => x.event === "retry-exhausted" && x.reason === "delay-budget"),
    `B OK: delay-budget exhaustion named + journaled (${d.result?.value})`);
  const tl = cli(["timeline", "retry-b1", "--state-dir", sd]);
  check(tl.out.includes('retry "always-down" exhausted at attempt 2/2 (max-attempts)'),
    `B OK: timeline names exhaustion in plain words`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "retry-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-max-attempts RetryRefusal") &&
    lines.includes("attempt-beyond-max RetryRefusal") && lines.includes("bounded") &&
    lines.includes("bad-outcome RetryRefusal") &&
    lines.includes("bad-backoff RetryRefusal") &&
    lines.includes("secret-name RetryRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field RetryRefusal") &&
    lines.includes("unknown-field RetryRefusal") &&
    lines.includes("policy-drift RetryRefusal") && lines.includes("drifts") &&
    lines.includes("attempt-skip RetryRefusal") && lines.includes("out of sequence") &&
    lines.includes("clean hostile:attempt1/3:retry=true") &&
    lines.includes("hostile:attempt2/3:retry=false"),
    `C OK: hostile specs refused named, clean policy intact (${lines.slice(0, 700)})`);
  check(retryEvents(sd, "retry-c1").filter((e) => e.event === "retry-attempt").length === 2,
    `C OK: only the two clean attempts journaled`);
  const d = runMode(sd, "retry-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage RetryRefusal") &&
    dlines.includes("direct-secret RetryRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-beyond-max RetryRefusal") &&
    dlines.includes("clean direct:attempt1/2"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "retry-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => retryEvents(sd, "retry-d1").some((e) => e.event === "retry-attempt"),
    60_000, "first attempt journaled, slow exec running");
  check(saw, `D OK: first failed attempt journaled before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "retry-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "retry-d1");
  const ev = retryEvents(sd, "retry-d1").filter((e) => e.event === "retry-attempt");
  check(drv2.rc === 0 && queueStatus(sd, "retry-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:kill:attempt1/3:retry=true") &&
    String(r.value).includes("kill:attempt2/3:retry=false:delay=0:left=1:exhausted=false:succeeded") &&
    ev.length === 2 && ev[0].attempt === 1 && ev[1].attempt === 2,
    `D OK: SIGKILL restart continues sequence exactly once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "retry-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "retry-e1") === "done" &&
    String(r.result?.value).includes("flaky:attempt3/3:retry=false") &&
    String(r.result?.value).includes("succeeded"),
    `E OK: mock leg — host-owned retry loop identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
