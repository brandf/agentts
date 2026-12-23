#!/usr/bin/env bun
/**
 * Circuit-breaker trap (PM sequence 2026-12-23e slice 1).
 *   A. Basic: check/fail/success-reset/fail/fail opens at
 *      threshold, open check refuses named CircuitOpen,
 *      other key independent, cooldown -> half-open probe,
 *      second check probe-in-flight refused, probe success
 *      closes; journal + timeline + circuit list query.
 *   B. Probe failure re-opens named, second probe closes.
 *   C. Hostile: bad threshold/cooldown/outcome, error
 *      mismatch, secret key+field, unknown field, policy
 *      drift refused named CircuitRefusal, only clean
 *      calls journaled; direct-trap garbage same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      breaker opened + refused; restart state exact,
 *      half-open probe closes exactly once.
 *   E. Mock leg: host-owned breaker identical.
 *   CIRCUIT_BREAKER_WORKDIR=<dir> bun tests/test-circuit-breaker.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-circuit-breaker.ts");
const WORKDIR = process.env.CIRCUIT_BREAKER_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "circuit-breaker-"));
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
function circuitEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("circuit-"));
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
  const r = runMode(sd, "circuit-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "circuit-a1") === "done" &&
    String(r.result?.value).includes("api:closed:allowed=true:failures=0/2:retryAfter=0:probe-succeeded") &&
    lines.includes("api:closed:allowed=true:failures=1/2:retryAfter=0:failure-recorded") &&
    lines.includes("api:closed:allowed=true:failures=0/2:retryAfter=0:success-recorded") &&
    lines.includes("api:open:allowed=false:failures=2/2:retryAfter=300:opened") &&
    lines.includes("open-check CircuitOpen") && lines.includes("is open") &&
    lines.includes("db:closed:allowed=true:failures=0/2") &&
    lines.includes("api:half-open:allowed=true:failures=2/2:retryAfter=0:half-open-probe") &&
    lines.includes("second-check CircuitOpen") && lines.includes("probe already in flight"),
    `A OK: open at threshold, named refusal, half-open probe closes (${r.result?.value} ${lines.slice(0, 400)} ${r.err.slice(0, 200)})`);
  const ev = circuitEvents(sd, "circuit-a1");
  check(ev.filter((e) => e.event === "circuit-opened").length === 1 &&
    ev.filter((e) => e.event === "circuit-half-open").length === 1 &&
    ev.filter((e) => e.event === "circuit-closed").length === 1 &&
    ev.filter((e) => e.event === "circuit-refused").length === 2 &&
    ev.some((e) => e.event === "circuit-refused" && e.reason === "open" &&
      e.retryAfterMs > 0 && e.retryAfterMs <= 300) &&
    ev.some((e) => e.event === "circuit-refused" && e.reason === "probe-in-flight"),
    `A OK: transitions + refusals journaled with cooldown (${ev.map((e) => e.event).join(",")})`);
  const tl = cli(["timeline", "circuit-a1", "--state-dir", sd]);
  check(tl.out.includes('circuit breaker "api" opened after 2 failure(s) (threshold 2, cooldown 300ms)') &&
    tl.out.includes('circuit breaker "api" half-open') &&
    tl.out.includes('circuit breaker "api" closed — probe succeeded'),
    `A OK: timeline names breaker transitions in plain words`);
  const list = cli(["circuit", "list", "circuit-a1", "--key", "api", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.circuits.length > 0 &&
    parsed.circuits.every((c: any) => c.key === "api") &&
    parsed.circuits.some((c: any) => c.status === "opened") &&
    parsed.circuits.some((c: any) => c.status === "closed"),
    `A OK: circuit list --key --json queries the decisions`);
}

// ---------------------------------------------------------------- B. probe failure re-opens
{
  const sd = stateDirFor("probe-fail");
  const r = runMode(sd, "circuit-b1", "probe-fail");
  const lines = (r.result?.lines ?? []).join("\n");
  check(String(r.result?.value).includes("flaky:closed:allowed=true:failures=0/1") &&
    lines.includes("flaky:open:allowed=false:failures=2/1:retryAfter=200:probe-failed") &&
    lines.includes("reopened-check CircuitOpen") &&
    circuitEvents(sd, "circuit-b1").filter((e) => e.event === "circuit-opened").length === 2 &&
    circuitEvents(sd, "circuit-b1").filter((e) => e.event === "circuit-closed").length === 1,
    `B OK: probe failure re-opens named, second probe closes (${r.result?.value})`);
  const tl = cli(["timeline", "circuit-b1", "--state-dir", sd]);
  check(tl.out.includes('circuit breaker "flaky" refused "check" while open'),
    `B OK: timeline names the open refusal in plain words`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "circuit-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("bad-threshold CircuitRefusal") &&
    lines.includes("bad-cooldown CircuitRefusal") &&
    lines.includes("bad-outcome CircuitRefusal") &&
    lines.includes("error-mismatch CircuitRefusal") &&
    lines.includes("secret-key CircuitRefusal") && lines.includes("secret-named") &&
    lines.includes("secret-field CircuitRefusal") &&
    lines.includes("unknown-field CircuitRefusal") &&
    lines.includes("policy-drift CircuitRefusal") && lines.includes("drifts") &&
    lines.includes("clean hostile:closed:allowed=true:failures=1/2") &&
    lines.includes("hostile:closed:allowed=true:failures=0/2"),
    `C OK: hostile specs refused named, clean breaker intact (${lines.slice(0, 700)})`);
  check(circuitEvents(sd, "circuit-c1").filter((e) => e.event === "circuit-call").length === 2,
    `C OK: only the two clean calls journaled`);
  const d = runMode(sd, "circuit-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage CircuitRefusal") &&
    dlines.includes("direct-secret CircuitRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-bad-threshold CircuitRefusal") &&
    dlines.includes("clean direct:closed:allowed=true:failures=0/2"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "circuit-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => circuitEvents(sd, "circuit-d1").some((e) => e.event === "circuit-refused"),
    60_000, "breaker opened + refused, slow exec running");
  check(saw, `D OK: breaker opened and refused before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "circuit-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "circuit-d1");
  const ev = circuitEvents(sd, "circuit-d1");
  check(drv2.rc === 0 && queueStatus(sd, "circuit-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:kill:open:allowed=false:failures=1/1") &&
    String(r.value).includes("kill:half-open:allowed=true:failures=1/1:retryAfter=0:half-open-probe") &&
    String(r.value).includes("kill:closed:allowed=true:failures=0/1:retryAfter=0:probe-succeeded") &&
    ev.filter((e) => e.event === "circuit-opened").length === 1 &&
    ev.filter((e) => e.event === "circuit-refused").length === 1 &&
    ev.filter((e) => e.event === "circuit-half-open").length === 1 &&
    ev.filter((e) => e.event === "circuit-closed").length === 1 &&
    ev.filter((e) => e.event === "circuit-call").length === 3,
    `D OK: SIGKILL restart state exact, probe closes exactly once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "circuit-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "circuit-e1") === "done" &&
    String(r.result?.value).includes("api:closed:allowed=true:failures=0/2") &&
    String(r.result?.value).includes("probe-succeeded"),
    `E OK: mock leg — host-owned breaker identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
