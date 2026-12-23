#!/usr/bin/env bun
/**
 * Fallback-chain trap (PM sequence 2026-12-23e slice 2).
 *   A. Basic: primary fails journaled, secondary wins,
 *      tertiary never attempted, settled call refuses
 *      named, independent chain wins first try; journal +
 *      timeline + fallback list query.
 *   B. Exhaustion: every candidate fails, exhaustion
 *      named, settled call refuses named.
 *   C. Hostile: empty/dup chain, bad/secret candidate,
 *      candidate outside chain, bad outcome, error
 *      mismatch, secret name+field, unknown field, skip,
 *      repeat, chain drift refused named FallbackRefusal,
 *      only clean attempts journaled; direct-trap garbage
 *      same.
 *   D. Cross-shift: driver SIGKILLed in slow exec after
 *      two fallbacks failed; restart third candidate wins,
 *      each attempt exactly once.
 *   E. Mock leg: host-owned chain identical.
 *   FALLBACK_CHAIN_WORKDIR=<dir> bun tests/test-fallback-chain.ts
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(DIR, "..");
const BUN = "/opt/hatch-image/bin/bun";
const WORKFLOW = path.join(ROOT, "tests", "workflows", "workflow-fallback-chain.ts");
const WORKDIR = process.env.FALLBACK_CHAIN_WORKDIR || fs.mkdtempSync(path.join(os.tmpdir(), "fallback-chain-"));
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
function fallbackEvents(sd: string, runId: string): any[] {
  return journalEvents(sd, runId).filter((e) => String(e.event).startsWith("fallback-"));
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
  const r = runMode(sd, "fallback-a1", "basic");
  const lines = (r.result?.lines ?? []).join("\n");
  check(queueStatus(sd, "fallback-a1") === "done" &&
    String(r.result?.value).includes("api:secondary#1:attempts=2:won=true:exhausted=false:next=-:succeeded") &&
    lines.includes("api:primary#0:attempts=1:won=false:exhausted=false:next=secondary:fallback") &&
    lines.includes("after-win FallbackRefusal") && lines.includes("already settled") &&
    lines.includes("db:only#0:attempts=1:won=true"),
    `A OK: first success wins, tertiary never attempted, settled refused (${r.result?.value} ${lines.slice(0, 400)} ${r.err.slice(0, 200)})`);
  const ev = fallbackEvents(sd, "fallback-a1");
  check(ev.filter((e) => e.event === "fallback-attempt" && e.name === "api").length === 2 &&
    ev.filter((e) => e.event === "fallback-won").length === 2 &&
    ev.filter((e) => e.event === "fallback-exhausted").length === 0 &&
    ev.some((e) => e.event === "fallback-attempt" && e.candidate === "primary" &&
      e.error === "primary down" && e.next === "secondary") &&
    !ev.some((e) => e.candidate === "tertiary"),
    `A OK: attempts + wins journaled, tertiary absent (${ev.map((e) => e.event).join(",")})`);
  const tl = cli(["timeline", "fallback-a1", "--state-dir", sd]);
  check(tl.out.includes('fallback chain "api" candidate "primary" failed — trying next fallback "secondary"') &&
    tl.out.includes('fallback chain "api" won by "secondary" after 2 attempt(s)'),
    `A OK: timeline names fallback attempts + win in plain words`);
  const list = cli(["fallback", "list", "fallback-a1", "--name", "api", "--json", "--state-dir", sd]);
  const parsed = JSON.parse(list.out);
  check(list.rc === 0 && parsed.fallbacks.length === 3 &&
    parsed.fallbacks.every((f: any) => f.name === "api") &&
    parsed.fallbacks.some((f: any) => f.status === "won" && f.candidate === "secondary"),
    `A OK: fallback list --name --json queries the attempts`);
}

// ---------------------------------------------------------------- B. exhaustion
{
  const sd = stateDirFor("exhaustion");
  const r = runMode(sd, "fallback-b1", "exhaustion");
  const lines = (r.result?.lines ?? []).join("\n");
  check(String(r.result?.value).includes("all-down:beta#1:attempts=2:won=false:exhausted=true:next=-:exhausted") &&
    lines.includes("after-exhausted FallbackRefusal") && lines.includes("already settled") &&
    fallbackEvents(sd, "fallback-b1").filter((e) => e.event === "fallback-exhausted").length === 1 &&
    fallbackEvents(sd, "fallback-b1").filter((e) => e.event === "fallback-attempt").length === 2,
    `B OK: exhaustion named, settled refused (${r.result?.value})`);
  const tl = cli(["timeline", "fallback-b1", "--state-dir", sd]);
  check(tl.out.includes('fallback chain "all-down" exhausted — all 2 candidate(s) failed') &&
    tl.out.includes('candidate "beta" failed — no fallbacks left'),
    `B OK: timeline names exhaustion in plain words`);
}

// ---------------------------------------------------------------- C. hostile
{
  const sd = stateDirFor("hostile");
  const r = runMode(sd, "fallback-c1", "hostile");
  const lines = (r.result?.lines ?? []).join("\n");
  check(r.result?.value === "hostile-done" &&
    lines.includes("empty-chain FallbackRefusal") &&
    lines.includes("dup-chain FallbackRefusal") && lines.includes("repeats a candidate") &&
    lines.includes("bad-candidate FallbackRefusal") &&
    lines.includes("secret-candidate FallbackRefusal") && lines.includes("secret-named") &&
    lines.includes("outside-chain FallbackRefusal") && lines.includes("not in the declared chain") &&
    lines.includes("bad-outcome FallbackRefusal") &&
    lines.includes("error-mismatch FallbackRefusal") &&
    lines.includes("secret-name FallbackRefusal") &&
    lines.includes("secret-field FallbackRefusal") &&
    lines.includes("unknown-field FallbackRefusal") &&
    lines.includes("skip FallbackRefusal") && lines.includes("out of order") &&
    lines.includes("repeat FallbackRefusal") &&
    lines.includes("chain-drift FallbackRefusal") && lines.includes("drifts") &&
    lines.includes("clean hostile:first#0:attempts=1:won=false:exhausted=false:next=second:fallback") &&
    lines.includes("hostile:second#1:attempts=2:won=true"),
    `C OK: hostile specs refused named, clean chain intact (${lines.slice(0, 900)})`);
  check(fallbackEvents(sd, "fallback-c1").filter((e) => e.event === "fallback-attempt").length === 2,
    `C OK: only the two clean attempts journaled`);
  const d = runMode(sd, "fallback-c2", "direct-hostile");
  const dlines = (d.result?.lines ?? []).join("\n");
  check(d.result?.value === "direct-hostile-done" &&
    dlines.includes("direct-garbage FallbackRefusal") &&
    dlines.includes("direct-secret FallbackRefusal") && dlines.includes("secret-named") &&
    dlines.includes("direct-dup FallbackRefusal") &&
    dlines.includes("clean direct:only#0:attempts=1:won=true"),
    `C OK: direct trap() garbage gets the same named refusals`);
}

// ---------------------------------------------------------------- D. kill cross-shift
{
  const sd = stateDirFor("kill");
  check(submit(sd, "fallback-d1", "kill").rc === 0, `D OK: kill run submitted`);
  const driver = cliAsync(["queue", "run", "--adapter", "direct", "--gates", "hold", "--state-dir", sd]);
  const saw = await waitFor(
    () => fallbackEvents(sd, "fallback-d1").filter((e) => e.event === "fallback-attempt").length === 2,
    60_000, "two fallbacks failed, slow exec running");
  check(saw, `D OK: two fallbacks failed before kill`);
  try { process.kill(-driver.pid, "SIGKILL"); } catch { /* already gone */ }
  await driver.done;
  let drv2 = drive(sd);
  if (queueStatus(sd, "fallback-d1") !== "done") drv2 = drive(sd);
  const r = result(sd, "fallback-d1");
  const ev = fallbackEvents(sd, "fallback-d1");
  const attempts = ev.filter((e) => e.event === "fallback-attempt");
  check(drv2.rc === 0 && queueStatus(sd, "fallback-d1") === "done" &&
    String(r.value).startsWith("kill:slow-done:kill:primary#0:attempts=1") &&
    String(r.value).includes("kill:secondary#1:attempts=2:won=false") &&
    String(r.value).includes("kill:tertiary#2:attempts=3:won=true:exhausted=false:next=-:succeeded") &&
    attempts.length === 3 &&
    attempts.map((e) => e.candidate).join(",") === "primary,secondary,tertiary" &&
    ev.filter((e) => e.event === "fallback-won").length === 1 &&
    ev.filter((e) => e.event === "fallback-exhausted").length === 0,
    `D OK: SIGKILL restart third candidate wins, each attempt exactly once (rc=${drv2.rc} value=${r.value} err=${drv2.err.slice(0, 200)})`);
}

// ---------------------------------------------------------------- E. mock
{
  const sd = stateDirFor("mock");
  const r = runMode(sd, "fallback-e1", "mock", { adapter: "mock" });
  check(queueStatus(sd, "fallback-e1") === "done" &&
    String(r.result?.value).includes("api:secondary#1:attempts=2:won=true"),
    `E OK: mock leg — host-owned chain identical (${r.err.slice(0, 200)})`);
}

console.log(FAILURES.length ? `\nFAIL ${FAILURES.length}/${checks}` : `\nPASS ${checks} OK`);
process.exit(FAILURES.length ? 1 : 0);
